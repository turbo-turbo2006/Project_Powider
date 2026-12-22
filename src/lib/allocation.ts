export interface ProviderSnapshot {
  id: number;
  name: string;
  monthlyQuota: number;
  leadsUsed: number;
  isActive: boolean;
}

export interface ServiceRule {
  id: number;
  code: string;
  name: string;
  description: string;
  mandatoryProviderIds: number[];
  poolProviderIds: number[];
}

export interface AllocationSelection {
  providerId: number;
  role: 'mandatory' | 'rotated';
}

export type AllocationPlan =
  | {
      status: 'allocated';
      selected: AllocationSelection[];
      nextLastRotatedProviderId: number;
    }
  | {
      status: 'pending_allocation';
      reason: string;
      selected: [];
      nextLastRotatedProviderId: number | null;
    };

export const REQUIRED_PROVIDERS_PER_LEAD = 3;

export const SEED_SERVICES: ServiceRule[] = [
  {
    id: 1,
    code: 'SERVICE_1',
    name: 'Service 1',
    description: 'Mandatory allocation to Provider 1 plus 2 rotated providers from Providers 2, 3, and 4.',
    mandatoryProviderIds: [1],
    poolProviderIds: [2, 3, 4],
  },
  {
    id: 2,
    code: 'SERVICE_2',
    name: 'Service 2',
    description: 'Mandatory allocation to Provider 5 plus 2 rotated providers from Providers 6, 7, and 8.',
    mandatoryProviderIds: [5],
    poolProviderIds: [6, 7, 8],
  },
  {
    id: 3,
    code: 'SERVICE_3',
    name: 'Service 3',
    description: 'Mandatory allocation to Providers 1 and 4 plus 1 rotated provider from Providers 2, 3, 5, 6, 7, and 8.',
    mandatoryProviderIds: [1, 4],
    poolProviderIds: [2, 3, 5, 6, 7, 8],
  },
];

export const SEED_PROVIDER_SERVICES: Array<{ providerId: number; serviceIds: number[] }> = [
  { providerId: 1, serviceIds: [1, 3] },
  { providerId: 2, serviceIds: [1, 3] },
  { providerId: 3, serviceIds: [1, 3] },
  { providerId: 4, serviceIds: [1, 3] },
  { providerId: 5, serviceIds: [2, 3] },
  { providerId: 6, serviceIds: [2, 3] },
  { providerId: 7, serviceIds: [2, 3] },
  { providerId: 8, serviceIds: [2, 3] },
];

export function normalizeMobileNumber(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits;
}

export function getCurrentQuotaPeriod(date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Pure, deterministic provider selection implementing Prowider's allocation rules:
 * - Every allocated lead goes to EXACTLY 3 distinct providers.
 * - Mandatory providers must be active and below their monthly quota; otherwise mark pending_allocation.
 * - Remaining slots are selected using persistent round-robin rotation starting strictly after lastRotatedProviderId.
 * - Never returns a partial allocation (all 3 or pending_allocation with explicit reason).
 */
export function selectProvidersForLead(params: {
  rule: ServiceRule;
  providers: ProviderSnapshot[];
  lastRotatedProviderId: number | null;
}): AllocationPlan {
  const { rule, providers, lastRotatedProviderId } = params;
  const providerMap = new Map<number, ProviderSnapshot>(providers.map((p) => [p.id, p]));

  const mandatoryIds = Array.from(new Set(rule.mandatoryProviderIds));
  const blockedMandatoryReasons: string[] = [];

  for (const id of mandatoryIds) {
    const provider = providerMap.get(id);
    if (!provider) {
      blockedMandatoryReasons.push(`Mandatory Provider ${id} was not found`);
      continue;
    }
    if (!provider.isActive) {
      blockedMandatoryReasons.push(`Mandatory ${provider.name} is inactive`);
      continue;
    }
    if (provider.leadsUsed >= provider.monthlyQuota) {
      blockedMandatoryReasons.push(
        `Mandatory ${provider.name} exhausted monthly quota (${provider.leadsUsed}/${provider.monthlyQuota})`,
      );
    }
  }

  if (blockedMandatoryReasons.length > 0) {
    return {
      status: 'pending_allocation',
      reason: blockedMandatoryReasons.join('; '),
      selected: [],
      nextLastRotatedProviderId: lastRotatedProviderId,
    };
  }

  const rotatedNeeded = REQUIRED_PROVIDERS_PER_LEAD - mandatoryIds.length;
  const mandatorySet = new Set(mandatoryIds);
  const orderedPool = [...rule.poolProviderIds]
    .filter((id) => !mandatorySet.has(id))
    .sort((a, b) => a - b);

  // Build circular order starting strictly after lastRotatedProviderId
  let rotatedOrder = orderedPool;
  if (lastRotatedProviderId !== null && orderedPool.length > 0) {
    const nextGreaterIdx = orderedPool.findIndex((id) => id > lastRotatedProviderId);
    if (nextGreaterIdx !== -1) {
      rotatedOrder = [
        ...orderedPool.slice(nextGreaterIdx),
        ...orderedPool.slice(0, nextGreaterIdx),
      ];
    }
  }

  const eligiblePool = rotatedOrder
    .map((id) => providerMap.get(id))
    .filter(
      (p): p is ProviderSnapshot =>
        Boolean(p && p.isActive && p.leadsUsed < p.monthlyQuota),
    );

  if (eligiblePool.length < rotatedNeeded) {
    const ineligibleSummary = orderedPool
      .map((id) => providerMap.get(id))
      .filter((p): p is ProviderSnapshot => Boolean(p))
      .filter((p) => !p.isActive || p.leadsUsed >= p.monthlyQuota)
      .map((p) =>
        !p.isActive
          ? `${p.name} (inactive)`
          : `${p.name} (quota ${p.leadsUsed}/${p.monthlyQuota})`,
      );

    const detail = ineligibleSummary.length > 0 ? ` — unavailable: ${ineligibleSummary.join(', ')}` : '';
    return {
      status: 'pending_allocation',
      reason: `Insufficient eligible pool providers for ${rule.name}: need ${rotatedNeeded}, found ${eligiblePool.length}${detail}`,
      selected: [],
      nextLastRotatedProviderId: lastRotatedProviderId,
    };
  }

  const pickedPool = eligiblePool.slice(0, rotatedNeeded);
  const selected: AllocationSelection[] = [
    ...mandatoryIds.map((providerId) => ({ providerId, role: 'mandatory' as const })),
    ...pickedPool.map((p) => ({ providerId: p.id, role: 'rotated' as const })),
  ];

  // Safety invariant check: never allow duplicates or != 3 providers
  const uniqueIds = new Set(selected.map((s) => s.providerId));
  if (uniqueIds.size !== REQUIRED_PROVIDERS_PER_LEAD) {
    return {
      status: 'pending_allocation',
      reason: `Allocation rule invariant failed for ${rule.name}: expected ${REQUIRED_PROVIDERS_PER_LEAD} distinct providers`,
      selected: [],
      nextLastRotatedProviderId: lastRotatedProviderId,
    };
  }

  const nextLastRotatedProviderId =
    pickedPool.length > 0
      ? pickedPool[pickedPool.length - 1].id
      : (lastRotatedProviderId ?? 0);

  return {
    status: 'allocated',
    selected,
    nextLastRotatedProviderId,
  };
}
