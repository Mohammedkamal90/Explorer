import { mkdir, open, readFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pair } from '../discovery/pair-scanner.js';
import type { PairWithBalances } from '../discovery/pair-balances.js';
import type { TokenRow } from '../report/markdown.js';

export type FactoryCheckpoint = { nextBlock: number; complete: boolean; deploymentBlock: number | 'Unknown' };
export type Manifest = {
  version: 1;
  id: string;
  networkKey: string;
  chainId: number;
  fromBlock: number;
  toBlock: number;
  balanceBlock: number;
  scanTimestamp: string;
  status: 'scanning' | 'balances' | 'tokens' | 'complete';
  factories: Record<string, FactoryCheckpoint>;
};
export type BalanceRecord = { pairAddress: string; status: 'included' | 'below-minimum' | 'zero-or-unknown' | 'error'; pair?: PairWithBalances; error?: string };
export type SessionData = { directory: string; manifest: Manifest; pairs: Pair[]; balances: Map<string, BalanceRecord>; tokens: Map<string, TokenRow>; errors: string[] };

const checkpointRoot = (reportDir: string) => join(reportDir, '.checkpoints');
const validId = (id: string) => /^[a-z0-9][a-z0-9-]{4,100}$/i.test(id);

async function appendDurably(file: string, record: unknown): Promise<void> {
  const handle = await open(file, 'a');
  try { await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
}

async function writeManifest(directory: string, manifest: Manifest): Promise<void> {
  const path = join(directory, 'manifest.json');
  const temporary = `${path}.${process.pid}.tmp`;
  const handle = await open(temporary, 'w');
  try { await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temporary, path);
  try { const dir = await open(directory, 'r'); try { await dir.sync(); } finally { await dir.close(); } } catch { /* Directory fsync is unsupported on some filesystems. */ }
}

async function readJournal<T>(file: string): Promise<T[]> {
  let content: string;
  try { content = await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const lines = content.split('\n');
  const hasTrailingNewline = content.endsWith('\n');
  if (hasTrailingNewline) lines.pop();
  const records: T[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line) as T); }
    catch (error) {
      if (index === lines.length - 1 && !hasTrailingNewline) break; // A power loss may truncate only the last append.
      throw new Error(`Checkpoint journal is corrupt at ${file}, line ${index + 1}: ${String(error)}`);
    }
  }
  return records;
}

export async function createSession(reportDir: string, manifest: Manifest): Promise<SessionData> {
  const root = checkpointRoot(reportDir);
  const directory = join(root, manifest.id);
  await mkdir(directory, { recursive: true });
  await writeManifest(directory, manifest);
  return { directory, manifest, pairs: [], balances: new Map(), tokens: new Map(), errors: [] };
}

export async function loadSession(reportDir: string, id: string, networkKey: string): Promise<SessionData> {
  const root = checkpointRoot(reportDir);
  await mkdir(root, { recursive: true });
  const sessionId = id === 'latest' ? await findLatestSession(root, networkKey) : id;
  if (!validId(sessionId)) throw new Error(`Invalid or unavailable checkpoint ID "${id}"`);
  const directory = join(root, sessionId);
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as Manifest;
  if (manifest.version !== 1) throw new Error(`Checkpoint ${sessionId} has an unsupported version`);
  if (manifest.networkKey !== networkKey) throw new Error(`Checkpoint belongs to ${manifest.networkKey}, not ${networkKey}`);
  if (manifest.status === 'complete') throw new Error(`Checkpoint ${sessionId} is already complete; start a new scan instead`);
  const pairRecords = await readJournal<Pair>(join(directory, 'pairs.jsonl'));
  const pairs = [...new Map(pairRecords.map(pair => [pair.pair.toLowerCase(), pair])).values()];
  const balanceRecords = await readJournal<BalanceRecord>(join(directory, 'balances.jsonl'));
  const balances = new Map<string, BalanceRecord>();
  for (const record of balanceRecords) balances.set(record.pairAddress.toLowerCase(), record);
  const tokenRecords = await readJournal<{ address: string; row: TokenRow }>(join(directory, 'tokens.jsonl'));
  const tokens = new Map<string, TokenRow>();
  for (const record of tokenRecords) tokens.set(record.address.toLowerCase(), record.row);
  const errors = await readJournal<{ message: string }>(join(directory, 'errors.jsonl'));
  return { directory, manifest, pairs, balances, tokens, errors: errors.map(record => record.message) };
}

async function findLatestSession(root: string, networkKey: string): Promise<string> {
  const candidates: Array<{ id: string; timestamp: number }> = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validId(entry.name)) continue;
    try {
      const manifest = JSON.parse(await readFile(join(root, entry.name, 'manifest.json'), 'utf8')) as Manifest;
      if (manifest.networkKey === networkKey && manifest.status !== 'complete') candidates.push({ id: entry.name, timestamp: Date.parse(manifest.scanTimestamp) });
    } catch { /* Ignore incomplete session directories. */ }
  }
  candidates.sort((a, b) => b.timestamp - a.timestamp);
  if (!candidates.length) throw new Error(`No resumable checkpoint found for ${networkKey}`);
  return candidates[0]!.id;
}

export async function checkpointPairs(session: SessionData, pairs: Pair[], factoryAddress: string, state: FactoryCheckpoint): Promise<void> {
  for (const pair of pairs) await appendDurably(join(session.directory, 'pairs.jsonl'), pair);
  session.manifest.factories[factoryAddress.toLowerCase()] = state;
  await writeManifest(session.directory, session.manifest);
  const merged = new Map(session.pairs.map(pair => [pair.pair.toLowerCase(), pair]));
  for (const pair of pairs) merged.set(pair.pair.toLowerCase(), pair);
  session.pairs = [...merged.values()];
}

export async function checkpointFactory(session: SessionData, factoryAddress: string, state: FactoryCheckpoint): Promise<void> {
  session.manifest.factories[factoryAddress.toLowerCase()] = state;
  await writeManifest(session.directory, session.manifest);
}

export async function checkpointBalance(session: SessionData, record: BalanceRecord): Promise<void> {
  await appendDurably(join(session.directory, 'balances.jsonl'), record);
  session.balances.set(record.pairAddress.toLowerCase(), record);
}

export async function checkpointToken(session: SessionData, address: string, row: TokenRow): Promise<void> {
  await appendDurably(join(session.directory, 'tokens.jsonl'), { address, row });
  session.tokens.set(address.toLowerCase(), row);
}

export async function checkpointError(session: SessionData, message: string): Promise<void> {
  await appendDurably(join(session.directory, 'errors.jsonl'), { message });
  session.errors.push(message);
}

export async function saveManifest(session: SessionData): Promise<void> {
  await writeManifest(session.directory, session.manifest);
}
