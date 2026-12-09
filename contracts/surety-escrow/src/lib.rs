//! Surety escrow: CCD held for a paid job between two agents registered in Concordium's Agent Registry (CIS-8004).
//!
//! Lifecycle of a job:
//! - `open_job` (payable): the buyer locks the price. The contract asks the Agent Registry itself: both agents must exist,
//!   be Active, and the registry's owner or agent wallet must be the buyer (the sender) and the named seller account.
//! - `deliver`: the seller anchors the sha256 of its delivery before `deliver_by`.
//! - `approve`: the buyer pays the seller at once. Or `contest` inside the contest window with an evidence hash.
//!   If the window lapses without a contest, anyone may `release` to the seller.
//! - `decide`: only the arbiter fixed at init, only on a contested job: Release pays the seller, Refund pays the buyer.
//! - `refund_undelivered`: the buyer, once `deliver_by` has passed with nothing delivered.
//! Each outcome moves the seller agent's on-chain record (keyed by its registry agent id). There is no withdraw: nobody can
//! take the funds out except to the buyer or the seller of that job.
//!
//! The registry-answer decoding is adapted from HarshAnand1900/accountable-report-inbox (MIT), see NOTICE.
#![no_std]
use concordium_std::*;

pub type JobId = u64;
pub type Hash = [u8; 32];

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Outcome {
    Release,
    Refund,
}

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum JobStatus {
    Open,
    Delivered,
    Contested,
    Approved,
    Released,
    RefundedUndelivered,
    DecidedRelease,
    DecidedRefund,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct Job {
    pub buyer_agent_id: u64,
    pub seller_agent_id: u64,
    pub buyer: AccountAddress,
    pub seller: AccountAddress,
    pub amount: Amount,
    pub spec_hash: Hash,
    pub opened_at: Timestamp,
    pub deliver_by: Timestamp,
    pub status: JobStatus,
    pub delivery_hash: Option<Hash>,
    pub delivered_at: Option<Timestamp>,
    pub evidence_hash: Option<Hash>,
    pub ruling_hash: Option<Hash>,
    pub settled_at: Option<Timestamp>,
}

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Reputation {
    /// Jobs paid out without a dispute (approved by the buyer or released after the window).
    pub completed: u64,
    pub contested: u64,
    pub disputes_lost: u64,
    pub disputes_won: u64,
    pub undelivered: u64,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct JobEntry {
    pub job_id: JobId,
    pub job: Job,
}

/// CIS-8004's `agentOf` answer, in the registry's own field order, read up to `status`; the fields after it are left unread.
#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct RegistryAgent {
    #[concordium(size_length = 1)]
    pub token_id: Vec<u8>,
    pub owner_account: AccountAddress,
    pub agent_uri: Option<String>,
    pub metadata_hash: Option<[u8; 32]>,
    pub external_reference: Option<ExternalReference>,
    pub agent_wallet: Option<AccountAddress>,
    pub status: AgentStatus,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct ExternalReference {
    pub contract_address: ContractAddress,
    pub kind: ExternalKind,
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub enum ExternalKind {
    Cis8(Cis8Key),
}

#[derive(Serialize, SchemaType, Clone, PartialEq, Eq, Debug)]
pub struct Cis8Key {
    pub namespace: String,
    pub key_type: String,
    pub public_key: Vec<u8>,
}

#[derive(Serialize, SchemaType, Clone, Copy, PartialEq, Eq, Debug)]
pub enum AgentStatus {
    Active,
    Revoked,
}

/// A CIS-8004 token id: the agent number as u64 little-endian, sent with a one-byte length.
#[derive(Serialize, SchemaType)]
pub struct TokenId {
    #[concordium(size_length = 1)]
    pub id: Vec<u8>,
}

impl TokenId {
    pub fn of(agent: u64) -> TokenId {
        TokenId { id: agent.to_le_bytes().to_vec() }
    }
}

#[derive(Serial, DeserialWithState)]
#[concordium(state_parameter = "S")]
pub struct State<S = StateApi> {
    registry: ContractAddress,
    arbiter: AccountAddress,
    contest_window: Duration,
    next_job: JobId,
    jobs: StateMap<JobId, Job, S>,
    reputation: StateMap<u64, Reputation, S>,
}

#[derive(Serialize, SchemaType)]
pub struct InitParams {
    /// Concordium's Agent Registry (CIS-8004). Fixed forever.
    pub registry: ContractAddress,
    /// The only account that can rule on a contested job. Fixed forever.
    pub arbiter: AccountAddress,
    /// How long after delivery the buyer may contest (milliseconds).
    pub contest_window_ms: u64,
}

#[derive(Serialize, SchemaType)]
pub struct Config {
    pub registry: ContractAddress,
    pub arbiter: AccountAddress,
    pub contest_window_ms: u64,
}

#[derive(Serialize, SchemaType)]
pub struct OpenJobParams {
    pub buyer_agent_id: u64,
    pub seller_agent_id: u64,
    pub seller: AccountAddress,
    pub spec_hash: Hash,
    pub deliver_by: Timestamp,
}

#[derive(Serialize, SchemaType)]
pub struct DeliverParams {
    pub job_id: JobId,
    pub delivery_hash: Hash,
}

#[derive(Serialize, SchemaType)]
pub struct ContestParams {
    pub job_id: JobId,
    pub evidence_hash: Hash,
}

#[derive(Serialize, SchemaType)]
pub struct DecideParams {
    pub job_id: JobId,
    pub outcome: Outcome,
    pub ruling_hash: Hash,
}

#[derive(Serial, SchemaType)]
#[concordium(repr(u8))]
pub enum Event {
    JobOpened { job_id: JobId, buyer_agent_id: u64, seller_agent_id: u64, buyer: AccountAddress, seller: AccountAddress, amount: Amount, spec_hash: Hash, deliver_by: Timestamp },
    Delivered { job_id: JobId, delivery_hash: Hash },
    Approved { job_id: JobId, to: AccountAddress, amount: Amount },
    Contested { job_id: JobId, evidence_hash: Hash },
    Released { job_id: JobId, to: AccountAddress, amount: Amount },
    Refunded { job_id: JobId, to: AccountAddress, amount: Amount },
    Decided { job_id: JobId, outcome: Outcome, ruling_hash: Hash, to: AccountAddress, amount: Amount },
}

#[derive(Debug, PartialEq, Eq, Reject, Serialize, SchemaType)]
pub enum Error {
    #[from(ParseError)]
    Parse,
    #[from(LogError)]
    Log,
    ZeroAmount,
    SenderNotAccount,
    SameAgent,
    BadDeadline,
    UnknownJob,
    WrongState,
    NotBuyer,
    NotSeller,
    NotArbiter,
    PastDeadline,
    DeadlineNotReached,
    WindowClosed,
    WindowStillOpen,
    TransferFailed,
    RegistryFailed,
    UnknownAgent,
    AgentRevoked,
    NotAgentOwner,
}

pub type ContractResult<T> = core::result::Result<T, Error>;

#[init(contract = "surety_escrow", parameter = "InitParams", event = "Event")]
fn init(ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<State> {
    let p: InitParams = ctx.parameter_cursor().get()?;
    Ok(State {
        registry: p.registry,
        arbiter: p.arbiter,
        contest_window: Duration::from_millis(p.contest_window_ms),
        next_job: 0,
        jobs: state_builder.new_map(),
        reputation: state_builder.new_map(),
    })
}

// Asks the Agent Registry contract about an agent (read-only call: nothing in the registry changes).
fn registry_agent(host: &Host<State>, agent: u64) -> ContractResult<Option<RegistryAgent>> {
    let registry = host.state().registry;
    let answer = host
        .invoke_contract_read_only(&registry, &TokenId::of(agent), EntrypointName::new_unchecked("agentOf"), Amount::zero())
        .map_err(|_| Error::RegistryFailed)?;
    let mut answer = answer.ok_or(Error::RegistryFailed)?;
    answer.get().map_err(|_| Error::RegistryFailed)
}

// The agent must be Active and `who` must be its registered owner or its registered agent wallet.
fn ensure_agent_controlled_by(host: &Host<State>, agent: u64, who: &AccountAddress) -> ContractResult<()> {
    let a = registry_agent(host, agent)?.ok_or(Error::UnknownAgent)?;
    ensure!(a.status == AgentStatus::Active, Error::AgentRevoked);
    ensure!(a.owner_account == *who || a.agent_wallet == Some(*who), Error::NotAgentOwner);
    Ok(())
}

fn sender_account(ctx: &ReceiveContext) -> ContractResult<AccountAddress> {
    match ctx.sender() {
        Address::Account(a) => Ok(a),
        Address::Contract(_) => Err(Error::SenderNotAccount),
    }
}

fn bump(host: &mut Host<State>, agent: u64, f: impl FnOnce(&mut Reputation)) {
    let mut r = host.state().reputation.get(&agent).map(|r| *r).unwrap_or_default();
    f(&mut r);
    let _ = host.state_mut().reputation.insert(agent, r);
}

#[receive(contract = "surety_escrow", name = "open_job", parameter = "OpenJobParams", return_value = "u64", error = "Error", mutable, payable, enable_logger)]
fn open_job(ctx: &ReceiveContext, host: &mut Host<State>, amount: Amount, logger: &mut impl HasLogger) -> ContractResult<JobId> {
    let p: OpenJobParams = ctx.parameter_cursor().get()?;
    let buyer = sender_account(ctx)?;
    ensure!(amount.micro_ccd > 0, Error::ZeroAmount);
    ensure!(p.buyer_agent_id != p.seller_agent_id, Error::SameAgent);
    let now = ctx.metadata().slot_time();
    ensure!(p.deliver_by > now, Error::BadDeadline);
    ensure_agent_controlled_by(host, p.buyer_agent_id, &buyer)?;
    ensure_agent_controlled_by(host, p.seller_agent_id, &p.seller)?;
    let job_id = host.state().next_job;
    host.state_mut().next_job = job_id + 1;
    let job = Job {
        buyer_agent_id: p.buyer_agent_id,
        seller_agent_id: p.seller_agent_id,
        buyer,
        seller: p.seller,
        amount,
        spec_hash: p.spec_hash,
        opened_at: now,
        deliver_by: p.deliver_by,
        status: JobStatus::Open,
        delivery_hash: None,
        delivered_at: None,
        evidence_hash: None,
        ruling_hash: None,
        settled_at: None,
    };
    let _ = host.state_mut().jobs.insert(job_id, job);
    logger.log(&Event::JobOpened { job_id, buyer_agent_id: p.buyer_agent_id, seller_agent_id: p.seller_agent_id, buyer, seller: p.seller, amount, spec_hash: p.spec_hash, deliver_by: p.deliver_by })?;
    Ok(job_id)
}

#[receive(contract = "surety_escrow", name = "deliver", parameter = "DeliverParams", error = "Error", mutable, enable_logger)]
fn deliver(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: DeliverParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    {
        let mut j = host.state_mut().jobs.get_mut(&p.job_id).ok_or(Error::UnknownJob)?;
        ensure!(ctx.sender().matches_account(&j.seller), Error::NotSeller);
        ensure!(j.status == JobStatus::Open, Error::WrongState);
        ensure!(now <= j.deliver_by, Error::PastDeadline);
        j.status = JobStatus::Delivered;
        j.delivery_hash = Some(p.delivery_hash);
        j.delivered_at = Some(now);
    }
    logger.log(&Event::Delivered { job_id: p.job_id, delivery_hash: p.delivery_hash })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "approve", parameter = "JobId", error = "Error", mutable, enable_logger)]
fn approve(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let job_id: JobId = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let (to, amount, agent) = {
        let mut j = host.state_mut().jobs.get_mut(&job_id).ok_or(Error::UnknownJob)?;
        ensure!(ctx.sender().matches_account(&j.buyer), Error::NotBuyer);
        ensure!(j.status == JobStatus::Delivered, Error::WrongState);
        j.status = JobStatus::Approved;
        j.settled_at = Some(now);
        (j.seller, j.amount, j.seller_agent_id)
    };
    host.invoke_transfer(&to, amount).map_err(|_| Error::TransferFailed)?;
    bump(host, agent, |r| r.completed += 1);
    logger.log(&Event::Approved { job_id, to, amount })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "contest", parameter = "ContestParams", error = "Error", mutable, enable_logger)]
fn contest(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: ContestParams = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let window = host.state().contest_window;
    let agent = {
        let mut j = host.state_mut().jobs.get_mut(&p.job_id).ok_or(Error::UnknownJob)?;
        ensure!(ctx.sender().matches_account(&j.buyer), Error::NotBuyer);
        ensure!(j.status == JobStatus::Delivered, Error::WrongState);
        let closes = j.delivered_at.ok_or(Error::WrongState)?.checked_add(window).ok_or(Error::WindowClosed)?;
        ensure!(now <= closes, Error::WindowClosed);
        j.status = JobStatus::Contested;
        j.evidence_hash = Some(p.evidence_hash);
        j.seller_agent_id
    };
    bump(host, agent, |r| r.contested += 1);
    logger.log(&Event::Contested { job_id: p.job_id, evidence_hash: p.evidence_hash })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "release", parameter = "JobId", error = "Error", mutable, enable_logger)]
fn release(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let job_id: JobId = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let window = host.state().contest_window;
    let (to, amount, agent) = {
        let mut j = host.state_mut().jobs.get_mut(&job_id).ok_or(Error::UnknownJob)?;
        ensure!(j.status == JobStatus::Delivered, Error::WrongState);
        let closes = j.delivered_at.ok_or(Error::WrongState)?.checked_add(window).ok_or(Error::WindowStillOpen)?;
        ensure!(now > closes, Error::WindowStillOpen);
        j.status = JobStatus::Released;
        j.settled_at = Some(now);
        (j.seller, j.amount, j.seller_agent_id)
    };
    host.invoke_transfer(&to, amount).map_err(|_| Error::TransferFailed)?;
    bump(host, agent, |r| r.completed += 1);
    logger.log(&Event::Released { job_id, to, amount })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "refund_undelivered", parameter = "JobId", error = "Error", mutable, enable_logger)]
fn refund_undelivered(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let job_id: JobId = ctx.parameter_cursor().get()?;
    let now = ctx.metadata().slot_time();
    let (to, amount, agent) = {
        let mut j = host.state_mut().jobs.get_mut(&job_id).ok_or(Error::UnknownJob)?;
        ensure!(ctx.sender().matches_account(&j.buyer), Error::NotBuyer);
        ensure!(j.status == JobStatus::Open, Error::WrongState);
        ensure!(now > j.deliver_by, Error::DeadlineNotReached);
        j.status = JobStatus::RefundedUndelivered;
        j.settled_at = Some(now);
        (j.buyer, j.amount, j.seller_agent_id)
    };
    host.invoke_transfer(&to, amount).map_err(|_| Error::TransferFailed)?;
    bump(host, agent, |r| r.undelivered += 1);
    logger.log(&Event::Refunded { job_id, to, amount })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "decide", parameter = "DecideParams", error = "Error", mutable, enable_logger)]
fn decide(ctx: &ReceiveContext, host: &mut Host<State>, logger: &mut impl HasLogger) -> ContractResult<()> {
    let p: DecideParams = ctx.parameter_cursor().get()?;
    ensure!(ctx.sender().matches_account(&host.state().arbiter), Error::NotArbiter);
    let now = ctx.metadata().slot_time();
    let (to, amount, agent) = {
        let mut j = host.state_mut().jobs.get_mut(&p.job_id).ok_or(Error::UnknownJob)?;
        ensure!(j.status == JobStatus::Contested, Error::WrongState);
        j.ruling_hash = Some(p.ruling_hash);
        j.settled_at = Some(now);
        match p.outcome {
            Outcome::Release => {
                j.status = JobStatus::DecidedRelease;
                (j.seller, j.amount, j.seller_agent_id)
            }
            Outcome::Refund => {
                j.status = JobStatus::DecidedRefund;
                (j.buyer, j.amount, j.seller_agent_id)
            }
        }
    };
    host.invoke_transfer(&to, amount).map_err(|_| Error::TransferFailed)?;
    match p.outcome {
        Outcome::Release => bump(host, agent, |r| r.disputes_won += 1),
        Outcome::Refund => bump(host, agent, |r| r.disputes_lost += 1),
    }
    logger.log(&Event::Decided { job_id: p.job_id, outcome: p.outcome, ruling_hash: p.ruling_hash, to, amount })?;
    Ok(())
}

#[receive(contract = "surety_escrow", name = "view_job", parameter = "JobId", return_value = "Option<Job>", error = "Error")]
fn view_job(ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Option<Job>> {
    let job_id: JobId = ctx.parameter_cursor().get()?;
    Ok(host.state().jobs.get(&job_id).map(|j| j.clone()))
}

#[receive(contract = "surety_escrow", name = "view_jobs", return_value = "Vec<JobEntry>", error = "Error")]
fn view_jobs(_ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Vec<JobEntry>> {
    Ok(host.state().jobs.iter().map(|(id, j)| JobEntry { job_id: *id, job: j.clone() }).collect())
}

#[receive(contract = "surety_escrow", name = "view_reputation", parameter = "u64", return_value = "Reputation", error = "Error")]
fn view_reputation(ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Reputation> {
    let agent: u64 = ctx.parameter_cursor().get()?;
    Ok(host.state().reputation.get(&agent).map(|r| *r).unwrap_or_default())
}

#[receive(contract = "surety_escrow", name = "view_config", return_value = "Config", error = "Error")]
fn view_config(_ctx: &ReceiveContext, host: &Host<State>) -> ContractResult<Config> {
    let s = host.state();
    Ok(Config { registry: s.registry, arbiter: s.arbiter, contest_window_ms: s.contest_window.millis() })
}

/// Test-only stand-in for the Agent Registry, built with `--features mock-registry`. Never in the deployed module.
#[cfg(feature = "mock-registry")]
pub mod mock_registry {
    use super::*;

    #[init(contract = "mock_registry")]
    fn init(_ctx: &InitContext, state_builder: &mut StateBuilder) -> InitResult<StateMap<Vec<u8>, RegistryAgent, StateApi>> {
        Ok(state_builder.new_map())
    }

    #[receive(contract = "mock_registry", name = "set", parameter = "RegistryAgent", mutable)]
    fn set(ctx: &ReceiveContext, host: &mut Host<StateMap<Vec<u8>, RegistryAgent, StateApi>>) -> ReceiveResult<()> {
        let a: RegistryAgent = ctx.parameter_cursor().get()?;
        let _ = host.state_mut().insert(a.token_id.clone(), a);
        Ok(())
    }

    #[receive(contract = "mock_registry", name = "agentOf", parameter = "TokenId")]
    fn agent_of(ctx: &ReceiveContext, host: &Host<StateMap<Vec<u8>, RegistryAgent, StateApi>>) -> ReceiveResult<Option<RegistryAgent>> {
        let t: TokenId = ctx.parameter_cursor().get()?;
        Ok(host.state().get(&t.id).map(|a| a.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // CIS-8004 agentOf for agent #1565 on testnet, read Dec 8 2026 (also used by accountable-report-inbox, MIT).
    const REAL: &str = "01081d06000000000000e126f03a52419ad5e3611d40dcfd724efa65a3e30a4de5f704e6c97015733f6f016000000068747470733a2f2f6167656e7463617264732e736974652f346575504b384e5a474b4e574a726e35586b71775438575061744236485a347933694c4e50734e4b3974475372316b59746b2f623861366562363436313631346538372e6a736f6e01b8a6eb6461614e879938667f59385275e3342736b61d2356bc72a76ac019729d01013200000000000000000000000000000027000000736f6c616e613a457457545241425a61597136694d6665594b6f755275313636565532787161310700000065643235353139200000001909346d6de87cc976726e108dd6346c0d428a15ec8266b1dd9d6d66f9336da401e126f03a52419ad5e3611d40dcfd724efa65a3e30a4de5f704e6c97015733f6f0076cae026a2010000000000000000";

    fn hex(s: &str) -> Vec<u8> { (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect() }

    #[test]
    fn reads_the_real_registry_answer() {
        let a: Option<RegistryAgent> = Cursor::new(hex(REAL)).get().unwrap();
        let a = a.expect("Some");
        assert_eq!(a.token_id, 1565u64.to_le_bytes().to_vec());
        assert_eq!(a.status, AgentStatus::Active);
        assert_eq!(to_bytes(&TokenId::of(1565)), hex("081d06000000000000"));
    }
}
