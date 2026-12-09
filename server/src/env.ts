import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const SERVER_DIR = fileURLToPath(new URL('../', import.meta.url));

/** Parses the repo-root .env (gitignored). Values already in process.env win. */
function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = ROOT + '.env';
  if (existsSync(p)) {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}
const fileEnv = loadEnv();
export const env = (k: string): string | undefined => process.env[k] ?? fileEnv[k];
export const need = (k: string): string => {
  const v = env(k);
  if (!v) throw new Error(`missing ${k} in repo .env`);
  return v;
};

export type Role = 'buyer' | 'seller' | 'arbiter' | 'sponsor';
export type Deployments = {
  network: string;
  contract: { index: number | string; subindex: number | string };
  moduleRef: string;
  registry: { index: number | string; subindex: number | string } | string;
  accounts: Record<Role, string>;
  agents: { buyer_agent_id: number | string | null; seller_agent_id: number | string | null };
};

/** deployments.json is written by the chain lane; absent until the contract is live. */
export function loadDeployments(): Deployments | null {
  const p = ROOT + 'deployments.json';
  if (!existsSync(p)) return null;
  const d = JSON.parse(readFileSync(p, 'utf8')) as Partial<Deployments>;
  return d.contract && d.accounts ? ({ agents: { buyer_agent_id: null, seller_agent_id: null }, ...d } as Deployments) : null; // partial file: chain lane is mid-deploy
}

export const roleKey = (r: Role) => need(`SURETY_${r.toUpperCase()}_KEY`);
export const roleAddress = (r: Role) => env(`SURETY_${r.toUpperCase()}_ADDRESS`) ?? loadDeployments()?.accounts[r];

export const PORT = Number(env('PORT') ?? 8787);
export const GRPC = { host: 'grpc.testnet.concordium.com', port: 20000 } as const;
export const EXPLORER = 'https://ccdexplorer.io/testnet';
export const REGISTRY = { index: 12802n, subindex: 0n } as const;
