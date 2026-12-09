//! End-to-end tests of the escrow on a simulated chain. Build first:
//!   cargo concordium build --out concordium-out/module.wasm.v1
//!   cargo concordium build --out concordium-out/mock-registry.wasm.v1 -- --features mock-registry
//! The registry stand-in speaks CIS-8004's agentOf in the registry's real wire format (see src/lib.rs tests).
use concordium_smart_contract_testing::*;
use concordium_std::Serial;
use surety_escrow::*;

const DEPLOYER: AccountAddress = AccountAddress([1; 32]);
const ARBITER: AccountAddress = AccountAddress([2; 32]);
const BUYER: AccountAddress = AccountAddress([3; 32]);
const SELLER: AccountAddress = AccountAddress([4; 32]);
const STRANGER: AccountAddress = AccountAddress([5; 32]);
const BUYER_WALLET: AccountAddress = AccountAddress([6; 32]);
const PRICE: Amount = Amount::from_ccd(100);
const WINDOW_MS: u64 = 60_000;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const BUYER_AGENT: u64 = 11;
const SELLER_AGENT: u64 = 22;
const SPEC: Hash = [9; 32];
const DELIVERY: Hash = [8; 32];
const EVIDENCE: Hash = [7; 32];
const RULING: Hash = [6; 32];

struct T {
    chain: Chain,
    contract: ContractAddress,
    registry: ContractAddress,
}

fn init(chain: &mut Chain, file: &str, name: &str, param: OwnedParameter) -> ContractAddress {
    let module = module_load_v1(file).expect("build the modules first (see the top of this file)");
    let deployed = chain.module_deploy_v1(Signer::with_one_key(), DEPLOYER, module).unwrap();
    chain
        .contract_init(Signer::with_one_key(), DEPLOYER, Energy::from(10_000), InitContractPayload {
            amount: Amount::zero(),
            mod_ref: deployed.module_reference,
            init_name: OwnedContractName::new_unchecked(format!("init_{name}")),
            param,
        })
        .unwrap()
        .contract_address
}

impl T {
    fn new() -> T {
        let mut chain = Chain::new();
        for a in [DEPLOYER, ARBITER, BUYER, SELLER, STRANGER, BUYER_WALLET] {
            chain.create_account(Account::new(a, Amount::from_ccd(10_000)));
        }
        let registry = init(&mut chain, "./concordium-out/mock-registry.wasm.v1", "mock_registry", OwnedParameter::empty());
        let params = InitParams { registry, arbiter: ARBITER, contest_window_ms: WINDOW_MS };
        let contract = init(&mut chain, "./concordium-out/module.wasm.v1", "surety_escrow", OwnedParameter::from_serial(&params).unwrap());
        let mut t = T { chain, contract, registry };
        t.register(BUYER_AGENT, BUYER, None, AgentStatus::Active);
        t.register(SELLER_AGENT, SELLER, None, AgentStatus::Active);
        t
    }

    fn register(&mut self, agent: u64, owner: AccountAddress, wallet: Option<AccountAddress>, status: AgentStatus) {
        let a = RegistryAgent {
            token_id: agent.to_le_bytes().to_vec(),
            owner_account: owner,
            agent_uri: Some("https://example.org/card.json".into()),
            metadata_hash: Some([7; 32]),
            external_reference: None,
            agent_wallet: wallet,
            status,
        };
        self.chain
            .contract_update(Signer::with_one_key(), DEPLOYER, Address::Account(DEPLOYER), Energy::from(20_000), UpdateContractPayload {
                amount: Amount::zero(),
                address: self.registry,
                receive_name: OwnedReceiveName::new_unchecked("mock_registry.set".into()),
                message: OwnedParameter::from_serial(&a).unwrap(),
            })
            .unwrap();
    }

    fn call<P: Serial>(&mut self, by: AccountAddress, name: &str, amount: Amount, p: &P) -> Result<ContractInvokeSuccess, ContractInvokeError> {
        self.chain.contract_update(Signer::with_one_key(), by, Address::Account(by), Energy::from(30_000), UpdateContractPayload {
            amount,
            address: self.contract,
            receive_name: OwnedReceiveName::new_unchecked(format!("surety_escrow.{name}")),
            message: OwnedParameter::from_serial(p).unwrap(),
        })
    }

    fn view<P: Serial, R: concordium_std::Deserial>(&self, name: &str, p: &P) -> R {
        self.chain
            .contract_invoke(DEPLOYER, Address::Account(DEPLOYER), Energy::from(30_000), UpdateContractPayload {
                amount: Amount::zero(),
                address: self.contract,
                receive_name: OwnedReceiveName::new_unchecked(format!("surety_escrow.{name}")),
                message: OwnedParameter::from_serial(p).unwrap(),
            })
            .unwrap()
            .parse_return_value()
            .unwrap()
    }

    fn now(&self) -> Timestamp { self.chain.block_time() }

    fn open_with(&mut self, by: AccountAddress, buyer_agent: u64, seller_agent: u64, seller: AccountAddress, amount: Amount, deliver_by: Timestamp) -> bool {
        self.call(by, "open_job", amount, &OpenJobParams { buyer_agent_id: buyer_agent, seller_agent_id: seller_agent, seller, spec_hash: SPEC, deliver_by }).is_ok()
    }

    fn open(&mut self) -> bool {
        let by = self.now().checked_add(Duration::from_millis(DAY_MS)).unwrap();
        self.open_with(BUYER, BUYER_AGENT, SELLER_AGENT, SELLER, PRICE, by)
    }

    fn deliver(&mut self, by: AccountAddress, job_id: u64) -> bool {
        self.call(by, "deliver", Amount::zero(), &DeliverParams { job_id, delivery_hash: DELIVERY }).is_ok()
    }
    fn approve(&mut self, by: AccountAddress, job_id: u64) -> bool { self.call(by, "approve", Amount::zero(), &job_id).is_ok() }
    fn contest(&mut self, by: AccountAddress, job_id: u64) -> bool {
        self.call(by, "contest", Amount::zero(), &ContestParams { job_id, evidence_hash: EVIDENCE }).is_ok()
    }
    fn release(&mut self, by: AccountAddress, job_id: u64) -> bool { self.call(by, "release", Amount::zero(), &job_id).is_ok() }
    fn refund_undelivered(&mut self, by: AccountAddress, job_id: u64) -> bool { self.call(by, "refund_undelivered", Amount::zero(), &job_id).is_ok() }
    fn decide(&mut self, by: AccountAddress, job_id: u64, outcome: Outcome) -> bool {
        self.call(by, "decide", Amount::zero(), &DecideParams { job_id, outcome, ruling_hash: RULING }).is_ok()
    }
    fn balance(&self, a: AccountAddress) -> Amount { self.chain.account_balance_available(a).unwrap() }
    fn escrowed(&self) -> Amount { self.chain.contract_balance(self.contract).unwrap() }
    fn job(&self, id: u64) -> Job { self.view::<_, Option<Job>>("view_job", &id).expect("job exists") }
    fn rep(&self, agent: u64) -> Reputation { self.view("view_reputation", &agent) }
    fn tick(&mut self, ms: u64) { self.chain.tick_block_time(Duration::from_millis(ms)).unwrap(); }

    /// A delivered job (id 0), escrow holding PRICE.
    fn delivered() -> T {
        let mut t = T::new();
        assert!(t.open());
        assert!(t.deliver(SELLER, 0));
        t
    }
}

#[test]
fn open_job_locks_the_price_and_records_the_job() {
    let mut t = T::new();
    let before = t.balance(BUYER);
    assert!(t.open());
    assert_eq!(t.escrowed(), PRICE);
    assert!(t.balance(BUYER) <= before - PRICE, "buyer paid the price");
    let j = t.job(0);
    assert_eq!((j.buyer, j.seller, j.amount, j.status), (BUYER, SELLER, PRICE, JobStatus::Open));
    assert_eq!((j.buyer_agent_id, j.seller_agent_id, j.spec_hash), (BUYER_AGENT, SELLER_AGENT, SPEC));
    assert!(t.open(), "a second job gets the next id");
    assert_eq!(t.view::<_, Vec<JobEntry>>("view_jobs", &()).len(), 2);
    let cfg: Config = t.view("view_config", &());
    assert_eq!((cfg.arbiter, cfg.registry, cfg.contest_window_ms), (ARBITER, t.registry, WINDOW_MS));
}

#[test]
fn open_job_is_checked_against_the_registry() {
    let mut t = T::new();
    let by = t.now().checked_add(Duration::from_millis(DAY_MS)).unwrap();
    assert!(!t.open_with(BUYER, BUYER_AGENT, SELLER_AGENT, SELLER, Amount::zero(), by), "no empty jobs");
    assert!(!t.open_with(BUYER, BUYER_AGENT, SELLER_AGENT, SELLER, PRICE, t.now()), "deadline must be in the future");
    assert!(!t.open_with(BUYER, BUYER_AGENT, BUYER_AGENT, SELLER, PRICE, by), "buyer and seller agent differ");
    assert!(!t.open_with(STRANGER, BUYER_AGENT, SELLER_AGENT, SELLER, PRICE, by), "sender must own the buyer agent");
    assert!(!t.open_with(BUYER, BUYER_AGENT, SELLER_AGENT, STRANGER, PRICE, by), "named seller must own the seller agent");
    assert!(!t.open_with(BUYER, 9999, SELLER_AGENT, SELLER, PRICE, by), "unknown buyer agent");
    assert!(!t.open_with(BUYER, BUYER_AGENT, 9999, SELLER, PRICE, by), "unknown seller agent");
    t.register(33, STRANGER, None, AgentStatus::Revoked);
    assert!(!t.open_with(STRANGER, 33, SELLER_AGENT, SELLER, PRICE, by), "revoked buyer agent");
    assert!(!t.open_with(BUYER, BUYER_AGENT, 33, STRANGER, PRICE, by), "revoked seller agent");
    assert_eq!(t.escrowed(), Amount::zero(), "nothing was locked by any rejected call");
    t.register(44, STRANGER, Some(BUYER_WALLET), AgentStatus::Active);
    assert!(t.open_with(BUYER_WALLET, 44, SELLER_AGENT, SELLER, PRICE, by), "the registered agent wallet may act as the buyer");
    assert!(t.open_with(BUYER, BUYER_AGENT, 44, BUYER_WALLET, PRICE, by), "and as the seller account");
}

#[test]
fn only_the_seller_delivers_once_before_the_deadline() {
    let mut t = T::new();
    assert!(t.open());
    assert!(!t.deliver(STRANGER, 0), "stranger");
    assert!(!t.deliver(BUYER, 0), "the buyer cannot deliver for the seller");
    assert!(!t.deliver(SELLER, 7), "unknown job");
    assert!(t.deliver(SELLER, 0));
    assert!(!t.deliver(SELLER, 0), "only once");
    let j = t.job(0);
    assert_eq!((j.status, j.delivery_hash), (JobStatus::Delivered, Some(DELIVERY)));
    assert!(j.delivered_at.is_some());
    let mut u = T::new();
    assert!(u.open());
    u.tick(DAY_MS + 1);
    assert!(!u.deliver(SELLER, 0), "after deliver_by");
}

#[test]
fn only_the_buyer_approves_a_delivered_job_and_the_seller_is_paid_once() {
    let mut t = T::new();
    assert!(t.open());
    assert!(!t.approve(BUYER, 0), "nothing delivered yet");
    assert!(t.deliver(SELLER, 0));
    assert!(!t.approve(SELLER, 0), "seller cannot approve its own work");
    assert!(!t.approve(STRANGER, 0));
    assert!(!t.approve(ARBITER, 0), "the arbiter cannot approve");
    let seller = t.balance(SELLER);
    assert!(t.approve(BUYER, 0));
    assert_eq!(t.balance(SELLER), seller + PRICE);
    assert_eq!(t.escrowed(), Amount::zero());
    assert_eq!(t.job(0).status, JobStatus::Approved);
    assert!(!t.approve(BUYER, 0), "no second payout");
    assert!(!t.contest(BUYER, 0), "a settled job cannot be contested");
    assert_eq!(t.rep(SELLER_AGENT), Reputation { completed: 1, ..Default::default() });
}

#[test]
fn only_the_buyer_contests_inside_the_window() {
    let mut t = T::delivered();
    assert!(!t.contest(SELLER, 0));
    assert!(!t.contest(STRANGER, 0));
    assert!(!t.contest(ARBITER, 0));
    assert!(t.contest(BUYER, 0));
    let j = t.job(0);
    assert_eq!((j.status, j.evidence_hash), (JobStatus::Contested, Some(EVIDENCE)));
    assert_eq!(t.escrowed(), PRICE, "funds stay locked until the arbiter rules");
    assert!(!t.contest(BUYER, 0), "once");
    assert!(!t.approve(BUYER, 0), "a contested job cannot be approved");
    assert!(!t.release(STRANGER, 0), "nor released");
    assert_eq!(t.rep(SELLER_AGENT), Reputation { contested: 1, ..Default::default() });
    let mut u = T::delivered();
    u.tick(WINDOW_MS + 1);
    assert!(!u.contest(BUYER, 0), "window closed");
    let mut w = T::new();
    assert!(w.open());
    assert!(!w.contest(BUYER, 0), "cannot contest before delivery");
}

#[test]
fn anyone_releases_after_the_window_never_before_and_never_a_contested_job() {
    let mut t = T::delivered();
    assert!(!t.release(STRANGER, 0), "window still open");
    t.tick(WINDOW_MS);
    assert!(!t.release(STRANGER, 0), "closes strictly after the window");
    t.tick(1);
    let seller = t.balance(SELLER);
    assert!(t.release(STRANGER, 0), "anyone may release");
    assert_eq!(t.balance(SELLER), seller + PRICE);
    assert_eq!(t.job(0).status, JobStatus::Released);
    assert!(!t.release(STRANGER, 0), "no second payout");
    assert_eq!(t.rep(SELLER_AGENT).completed, 1);
    let mut u = T::new();
    assert!(u.open());
    u.tick(WINDOW_MS + 1);
    assert!(!u.release(STRANGER, 0), "undelivered job is not releasable");
    let mut c = T::delivered();
    assert!(c.contest(BUYER, 0));
    c.tick(WINDOW_MS + 1);
    assert!(!c.release(STRANGER, 0), "contested job is not releasable");
}

#[test]
fn only_the_buyer_refunds_an_undelivered_job_after_the_deadline() {
    let mut t = T::new();
    assert!(t.open());
    assert!(!t.refund_undelivered(BUYER, 0), "deadline not reached");
    t.tick(DAY_MS + 1);
    assert!(!t.refund_undelivered(SELLER, 0), "seller");
    assert!(!t.refund_undelivered(STRANGER, 0), "stranger");
    let buyer = t.balance(BUYER);
    assert!(t.refund_undelivered(BUYER, 0));
    assert!(t.balance(BUYER) > buyer, "buyer got the price back net of its fee");
    assert_eq!(t.escrowed(), Amount::zero());
    assert_eq!(t.job(0).status, JobStatus::RefundedUndelivered);
    assert!(!t.refund_undelivered(BUYER, 0), "once");
    assert!(!t.deliver(SELLER, 0), "too late to deliver");
    assert_eq!(t.rep(SELLER_AGENT), Reputation { undelivered: 1, ..Default::default() });
    let mut d = T::delivered();
    d.tick(DAY_MS + 1);
    assert!(!d.refund_undelivered(BUYER, 0), "a delivered job is not refundable this way");
}

#[test]
fn only_the_arbiter_rules_and_only_on_a_contested_job() {
    let mut t = T::delivered();
    assert!(!t.decide(ARBITER, 0, Outcome::Refund), "not contested yet");
    assert!(t.contest(BUYER, 0));
    for who in [BUYER, SELLER, STRANGER, DEPLOYER] {
        assert!(!t.decide(who, 0, Outcome::Refund), "only the arbiter");
        assert!(!t.decide(who, 0, Outcome::Release), "only the arbiter");
    }
    assert_eq!(t.escrowed(), PRICE);
    let buyer = t.balance(BUYER);
    assert!(t.decide(ARBITER, 0, Outcome::Refund));
    assert_eq!(t.balance(BUYER), buyer + PRICE, "refund goes to the buyer");
    assert_eq!(t.escrowed(), Amount::zero());
    let j = t.job(0);
    assert_eq!((j.status, j.ruling_hash), (JobStatus::DecidedRefund, Some(RULING)));
    assert!(!t.decide(ARBITER, 0, Outcome::Release), "a ruling is final");
    assert_eq!(t.rep(SELLER_AGENT), Reputation { contested: 1, disputes_lost: 1, ..Default::default() });
}

#[test]
fn a_release_ruling_pays_the_seller_and_credits_the_dispute() {
    let mut t = T::delivered();
    assert!(t.contest(BUYER, 0));
    let seller = t.balance(SELLER);
    assert!(t.decide(ARBITER, 0, Outcome::Release));
    assert_eq!(t.balance(SELLER), seller + PRICE);
    assert_eq!(t.job(0).status, JobStatus::DecidedRelease);
    assert_eq!(t.rep(SELLER_AGENT), Reputation { contested: 1, disputes_won: 1, ..Default::default() });
    assert!(!t.decide(ARBITER, 99, Outcome::Release), "unknown job");
}

#[test]
fn reputation_is_keyed_per_seller_agent_and_starts_empty() {
    let mut t = T::new();
    assert_eq!(t.rep(SELLER_AGENT), Reputation::default());
    assert!(t.open());
    assert!(t.deliver(SELLER, 0));
    assert!(t.approve(BUYER, 0));
    assert_eq!(t.rep(SELLER_AGENT).completed, 1);
    assert_eq!(t.rep(BUYER_AGENT), Reputation::default(), "the buyer agent's record is untouched");
}
