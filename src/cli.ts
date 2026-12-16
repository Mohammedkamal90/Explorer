import 'dotenv/config';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonRpcProvider } from 'ethers';
import { NETWORKS, type Network } from './config/networks.js';
import { connectRpc } from './core/rpc.js';
import { parseBlockRange, findDeploymentBlock } from './core/block-range.js';
import { checkpointBalance, checkpointError, checkpointFactory, checkpointPairs, checkpointToken, createSession, loadSession, saveManifest, type BalanceRecord, type FactoryCheckpoint, type Manifest, type SessionData } from './core/checkpoint.js';
import { scanFactory, type Pair } from './discovery/pair-scanner.js';
import { dedupeTokens, getTokenMetadata } from './discovery/token-metadata.js';
import { getContractInfo } from './discovery/contract-info.js';
import { renderReport, type TokenRow } from './report/markdown.js';
import { getPairBalances, type PairWithBalances } from './discovery/pair-balances.js';

const REPORT_DIR = '/run/media/glitch/Glitch/BUG-Bounty/PRIVATE/Deployed/Token';
function parseArgs(): Record<string, string> {
  const parsed: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i]!;
    if (!value.startsWith('--')) continue;
    const key = value.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { parsed[key] = next; i++; }
    else parsed[key] = 'true';
  }
  return parsed;
}
const args = parseArgs();
const prompt = createInterface({ input, output });
async function value(key: string, label: string): Promise<string> { return args[key] || await prompt.question(`${label}: `); }
function validChunkSize(v: string | undefined): number { if (v === undefined) return 2000; const n = Number(v); if (!Number.isSafeInteger(n) || n < 1 || n > 10000) throw new Error('Chunk size must be an integer from 1 to 10000 blocks'); return n; }
const pairKey = (address: string) => address.toLowerCase();

async function main() {
  let provider: JsonRpcProvider | undefined;
  try {
    const key = (await value('network', 'Network (bsc, ethereum, base, arbitrum, optimism, polygon)')).trim().toLowerCase();
    const selected: Network | undefined = NETWORKS[key];
    if (!selected) throw new Error(`Unsupported network "${key}". Choose: ${Object.keys(NETWORKS).join(', ')}`);
    const rpc = (args.rpc || process.env[`${key.toUpperCase()}_RPC_URL`] || await prompt.question('RPC URL: ')).trim();
    const chunkSize = validChunkSize(args['chunk-size']);
    const connected = await connectRpc(rpc, selected.chainId);
    provider = connected.provider;
    const latestBlock = connected.latestBlock;
    console.log(`LAST_BLOCK: ${latestBlock}`);

    let session: SessionData;
    if (args.resume) {
      session = await loadSession(REPORT_DIR, args.resume, key);
      if (session.manifest.chainId !== selected.chainId) throw new Error('Checkpoint chain ID does not match selected network');
      if (latestBlock < session.manifest.toBlock) throw new Error(`This endpoint is at block ${latestBlock}, below the checkpoint end block ${session.manifest.toBlock}`);
      if (!await provider.getBlock(session.manifest.balanceBlock)) throw new Error(`This endpoint cannot read the checkpoint balance snapshot block ${session.manifest.balanceBlock}`);
      console.log(`Resuming session ${session.manifest.id} at block range ${session.manifest.fromBlock}–${session.manifest.toBlock}; saved pairs: ${session.pairs.length}, completed balance checks: ${[...session.balances.values()].filter(x => x.status !== 'error').length}`);
    } else {
      const fromValue = args['from-block'] ?? await prompt.question('BLOCK_RANGE_FROM: ');
      const toValue = args['to-block'] ?? await prompt.question('BLOCK_RANGE_TO: ');
      const { fromBlock, toBlock } = parseBlockRange(fromValue.trim(), toValue.trim(), latestBlock);
      const now = new Date();
      const id = `${key}-${fromBlock}-${toBlock}-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
      const factories: Manifest['factories'] = {};
      for (const factory of selected.factories) factories[factory.address.toLowerCase()] = { nextBlock: fromBlock, complete: false, deploymentBlock: 'Unknown' };
      const manifest: Manifest = { version: 1, id, networkKey: key, chainId: selected.chainId, fromBlock, toBlock, balanceBlock: latestBlock, scanTimestamp: now.toISOString(), status: 'scanning', factories };
      session = await createSession(REPORT_DIR, manifest);
      console.log(`Scanning ${selected.name} blocks ${fromBlock}–${toBlock}`);
      console.log(`RESUME_SESSION: ${id}`);
    }

    const manifest = session.manifest;
    const scanErrors: string[] = [...session.errors];
    for (const factory of selected.factories) {
      const address = factory.address.toLowerCase();
      let state: FactoryCheckpoint = manifest.factories[address] ?? { nextBlock: manifest.fromBlock, complete: false, deploymentBlock: 'Unknown' };
      if (state.complete) {
        if (typeof state.deploymentBlock === 'number') factory.deploymentBlock = state.deploymentBlock;
        continue;
      }
      try {
        let deploymentBlock = state.deploymentBlock;
        if (typeof deploymentBlock !== 'number') {
          deploymentBlock = await findDeploymentBlock(provider, factory.address, manifest.toBlock);
          factory.deploymentBlock = deploymentBlock;
          state = { ...state, deploymentBlock };
          await checkpointFactory(session, address, state);
        } else factory.deploymentBlock = deploymentBlock;
        const actualStart = Math.max(manifest.fromBlock, deploymentBlock);
        if (actualStart > manifest.toBlock) {
          state = { nextBlock: manifest.toBlock + 1, complete: true, deploymentBlock };
          await checkpointFactory(session, address, state);
          continue;
        }
        const start = Math.max(actualStart, state.nextBlock);
        state = { ...state, nextBlock: start };
        await checkpointFactory(session, address, state);
        console.log(`${factory.dex} V2 factory ${factory.address}; scanning ${start}–${manifest.toBlock}${start > actualStart ? ` (resuming after ${start - 1})` : ''}`);
        await scanFactory(provider, factory, start, manifest.toBlock, chunkSize, async (batch, nextBlock) => {
          const nextState = { nextBlock, complete: false, deploymentBlock };
          await checkpointPairs(session, batch, address, nextState);
          state = nextState;
        });
        state = { nextBlock: manifest.toBlock + 1, complete: true, deploymentBlock };
        await checkpointFactory(session, address, state);
      } catch (error) {
        if (typeof state.deploymentBlock === 'number') factory.deploymentBlock = state.deploymentBlock;
        else factory.deploymentBlock = 'Unknown';
        const message = `${factory.dex} V2 factory scan paused at block ${state.nextBlock}: ${String(error)}`;
        console.error(message);
        scanErrors.push(message);
        await checkpointError(session, message);
      }
    }

    const discoveredPairs = session.pairs;
    const date = new Date(manifest.scanTimestamp);
    const now = Math.floor(date.getTime() / 1000);
    const reportPath = join(REPORT_DIR, `token-discovery-${key}-${date.toISOString().slice(0, 10)}.md`);
    await mkdir(REPORT_DIR, { recursive: true });
    const completedBalanceRecords = () => [...session.balances.values()].filter(record => record.status !== 'error');
    const includedPairs = () => completedBalanceRecords().filter(record => record.status === 'included' && record.pair).map(record => record.pair!);
    const tokenAddresses = () => dedupeTokens(includedPairs(), selected.chainId);
    const currentTokens = (): TokenRow[] => tokenAddresses().map(address => session.tokens.get(address.toLowerCase()) ?? ({ address, name: 'Unknown', symbol: 'Unknown', decimals: 'Unknown', totalSupply: 'Unknown', verification: 'Unknown', proxy: 'Unknown', deploymentTimestamp: null, ageDays: null }));
    const scanComplete = () => selected.factories.every(factory => manifest.factories[factory.address.toLowerCase()]?.complete);
    const pendingBalances = () => discoveredPairs.some(pair => session.balances.get(pairKey(pair.pair))?.status === 'error' || !session.balances.has(pairKey(pair.pair)));
    const writeCurrentReport = () => writeFile(reportPath, renderReport({ network: selected, fromBlock: manifest.fromBlock, toBlock: manifest.toBlock, timestamp: date, pairs: includedPairs(), discoveredPairCount: discoveredPairs.length, pairsChecked: completedBalanceRecords().length, nonzeroPairs: completedBalanceRecords().filter(record => record.pair?.hasBothBalances).length, belowMinimumExcluded: completedBalanceRecords().filter(record => record.status === 'below-minimum').length, balanceBlock: manifest.balanceBlock, tokens: currentTokens(), errors: [...new Set([...session.errors, ...scanErrors])], sessionId: manifest.id, sessionStatus: manifest.status }), 'utf8');

    manifest.status = scanComplete() ? 'balances' : 'scanning';
    await saveManifest(session);
    await writeCurrentReport();
    console.log(`Pair discovery has ${discoveredPairs.length} pairs. Resuming balance checks with ${completedBalanceRecords().length} already checkpointed.`);
    for (let i = 0; i < discoveredPairs.length; i++) {
      const pair = discoveredPairs[i]!;
      const previous = session.balances.get(pairKey(pair.pair));
      if (previous && previous.status !== 'error') continue;
      try {
        const result = await getPairBalances(provider, pair, manifest.balanceBlock, selected.chainId);
        let record: BalanceRecord;
        if (!result.hasBothBalances) record = { pairAddress: pair.pair, status: 'zero-or-unknown', pair: result };
        else if (result.excludedBelowMinimum) record = { pairAddress: pair.pair, status: 'below-minimum', pair: result };
        else record = { pairAddress: pair.pair, status: 'included', pair: result };
        await checkpointBalance(session, record);
        if (record.status === 'error') await checkpointError(session, `Pair ${pair.pair}: ${record.error}`);
      } catch (error) {
        const record: BalanceRecord = { pairAddress: pair.pair, status: 'error', error: String(error) };
        await checkpointBalance(session, record);
        await checkpointError(session, `Pair ${pair.pair} balance lookup: ${String(error)}`);
      }
      if ((i + 1) % 10 === 0 || i + 1 === discoveredPairs.length) {
        await writeCurrentReport();
        console.log(`Pair balances ${i + 1}/${discoveredPairs.length}; ${includedPairs().length} reportable pairs; ${completedBalanceRecords().length} balance outcomes checkpointed; report updated`);
      }
    }

    manifest.status = scanComplete() ? (pendingBalances() ? 'balances' : 'tokens') : 'scanning';
    await saveManifest(session);
    const addresses = tokenAddresses();
    for (let i = 0; i < addresses.length; i++) {
      const address = addresses[i]!;
      if (session.tokens.has(address.toLowerCase())) continue;
      try {
        console.log(`Token metadata ${i + 1}/${addresses.length}: ${address}`);
        const metadata = await getTokenMetadata(provider, address);
        const info = await getContractInfo(selected, address, process.env[selected.apiKeyEnv] || process.env.ETHERSCAN_API_KEY, provider, now);
        await checkpointToken(session, address, { ...metadata, ...info });
      } catch (error) {
        await checkpointError(session, `Token ${address}: ${String(error)}`);
      }
      if ((i + 1) % 10 === 0 || i + 1 === addresses.length) {
        await writeCurrentReport();
        console.log(`Token details ${i + 1}/${addresses.length}; ${session.tokens.size} token rows checkpointed; report updated`);
      }
    }

    const allTokensSaved = addresses.every(address => session.tokens.has(address.toLowerCase()));
    const allFactoriesDone = scanComplete();
    const allBalancesDone = !pendingBalances();
    manifest.status = allFactoriesDone && allBalancesDone && allTokensSaved ? 'complete' : !allFactoriesDone ? 'scanning' : !allBalancesDone ? 'balances' : 'tokens';
    await saveManifest(session);
    await writeCurrentReport();
    console.log(`Report written to ${reportPath}`);
    if (manifest.status === 'complete') console.log(`Session complete: ${manifest.id}`);
    else console.log(`Session checkpoint saved: ${manifest.id}; resume with --resume ${manifest.id} and a working --rpc endpoint.`);
    if (manifest.status !== 'complete') process.exitCode = 2;
  } finally {
    prompt.close();
    if (provider) await provider.destroy();
  }
}

main().catch(error => { console.error(`Scan failed: ${String(error)}`); process.exitCode = 1; });
