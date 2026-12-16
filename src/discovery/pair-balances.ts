import { Contract, formatUnits, type JsonRpcProvider } from 'ethers';
import { pairTokenRule } from '../config/pair-token-rules.js';
import type { Pair } from './pair-scanner.js';

const TOKEN_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

export type PairWithBalances = Pair & {
  token0Balance: string;
  token1Balance: string;
  balancesKnown: boolean;
  hasBothBalances: boolean;
  excludedBelowMinimum: boolean;
};

type TokenBalance = { raw: bigint | null; display: string; decimals: number | null };

function isContractCallFailure(error: unknown): boolean {
  const value = error as { code?: string; shortMessage?: string; message?: string };
  return value?.code === 'CALL_EXCEPTION' || /execution reverted|missing revert data/i.test(`${value?.shortMessage ?? ''} ${value?.message ?? ''}`);
}

async function readTokenBalance(provider: JsonRpcProvider, token: string, pair: string, blockTag: number): Promise<TokenBalance> {
  const contract = new Contract(token, TOKEN_ABI, provider);
  let raw: bigint;
  try {
    raw = BigInt(await contract.balanceOf(pair, { blockTag }));
  } catch (error) {
    if (!isContractCallFailure(error)) throw error;
    return { raw: null, display: 'Unknown', decimals: null };
  }

  try {
    const decimals = Number(await contract.decimals({ blockTag }));
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new Error('invalid decimals');
    return { raw, display: formatUnits(raw, decimals), decimals };
  } catch (error) {
    if (!isContractCallFailure(error)) throw error;
    return { raw, display: `${raw.toString()} raw units (decimals Unknown)`, decimals: null };
  }
}

function isBelowDeadThreshold(address: string, balance: TokenBalance, chainId: number): boolean {
  const rule = pairTokenRule(chainId, address);
  if (balance.raw === null || balance.decimals === null) return true;
  const threshold = (rule?.minimum ?? 10n) * 10n ** BigInt(balance.decimals);
  return balance.raw <= threshold;
}

/** Reads each underlying ERC-20's actual balance at the supplied block snapshot. */
export async function getPairBalances(provider: JsonRpcProvider, pair: Pair, blockTag: number, chainId: number): Promise<PairWithBalances> {
  const [token0, token1] = await Promise.all([
    readTokenBalance(provider, pair.token0, pair.pair, blockTag),
    readTokenBalance(provider, pair.token1, pair.pair, blockTag),
  ]);
  return {
    ...pair,
    token0Balance: token0.display,
    token1Balance: token1.display,
    balancesKnown: token0.raw !== null && token1.raw !== null,
    hasBothBalances: token0.raw !== null && token0.raw > 0n && token1.raw !== null && token1.raw > 0n,
    excludedBelowMinimum: isBelowDeadThreshold(pair.token0, token0, chainId) || isBelowDeadThreshold(pair.token1, token1, chainId),
  };
}
