/**
 * Post-condition check for an x402 PLT payment: the transaction is finalized, is a TokenUpdate carrying a TokenTransfer of
 * the given token, amount and recipient, and was sponsored (the sender paid no CCD). Exits non-zero otherwise.
 * Run: pnpm exec tsx verify-plt.ts <txhash> <token> <amount-atomic> <recipient-base58>
 */
import * as sdk from '@concordium/web-sdk';
import { connect, waitFinal } from './lib.ts';

const [hash, token, amount, recipient] = process.argv.slice(2);
if (!recipient) throw new Error('usage: verify-plt.ts <txhash> <token> <amount-atomic> <recipient>');
const fail = (m: string): never => { console.error('FAIL', m); process.exit(1); };
const { summary: s, blockHash } = (await waitFinal(connect(), sdk.TransactionHash.fromHexString(hash), 60_000)) as any;
if (s.type !== 'accountTransaction') fail('not an account transaction (' + s.type + ')');
if (s.transactionType !== 'tokenUpdate') fail('transaction type is ' + s.transactionType + ', not tokenUpdate');
const t = (s.events ?? []).find((e: any) => e.tag === 'TokenTransfer' && String(e.tokenId) === token && String(e.to?.address) === recipient && String(e.amount?.value) === amount);
if (!t) fail('no ' + amount + ' ' + token + ' TokenTransfer to ' + recipient + '; events: ' + JSON.stringify(s.events).slice(0, 500));
if (!s.sponsor || String(s.cost) !== '0') fail('not sponsored: sender paid ' + s.cost);
console.log('OK finalized tokenUpdate', JSON.stringify({ hash, block: blockHash, token, from: String(t.from.address), to: String(t.to.address), amount: String(t.amount.value), decimals: t.amount.decimals, sender_ccd_paid: String(s.cost), sponsor: String(s.sponsor.sponsor) }));
process.exit(0);
