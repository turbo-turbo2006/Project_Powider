import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEED_SERVICES,
  normalizeMobileNumber,
  selectProvidersForLead,
  type ProviderSnapshot,
} from './allocation.ts';

function makeProviders(overrides: Partial<Record<number, Partial<ProviderSnapshot>>> = {}): ProviderSnapshot[] {
  return Array.from({ length: 8 }, (_, idx) => {
    const id = idx + 1;
    return {
      id,
      name: `Provider ${id}`,
      monthlyQuota: 10,
      leadsUsed: 0,
      isActive: true,
      ...overrides[id],
    };
  });
}

test('Service 1 assigns mandatory Provider 1 and rotates fairly across 2, 3, 4', () => {
  const rule = SEED_SERVICES[0];
  let providers = makeProviders();
  let lastRotated: number | null = null;

  const first = selectProvidersForLead({ rule, providers, lastRotatedProviderId: lastRotated });
  assert.equal(first.status, 'allocated');
  assert.deepEqual(
    first.selected.map((s) => s.providerId),
    [1, 2, 3],
  );
  lastRotated = first.nextLastRotatedProviderId;

  const second = selectProvidersForLead({ rule, providers, lastRotatedProviderId: lastRotated });
  assert.equal(second.status, 'allocated');
  assert.deepEqual(
    second.selected.map((s) => s.providerId),
    [1, 4, 2],
  );
  lastRotated = second.nextLastRotatedProviderId;

  const third = selectProvidersForLead({ rule, providers, lastRotatedProviderId: lastRotated });
  assert.equal(third.status, 'allocated');
  assert.deepEqual(
    third.selected.map((s) => s.providerId),
    [1, 3, 4],
  );
});

test('Service 2 assigns mandatory Provider 5 and rotates across 6, 7, 8', () => {
  const rule = SEED_SERVICES[1];
  const providers = makeProviders();

  const first = selectProvidersForLead({ rule, providers, lastRotatedProviderId: null });
  assert.equal(first.status, 'allocated');
  assert.deepEqual(
    first.selected.map((s) => s.providerId),
    [5, 6, 7],
  );

  const second = selectProvidersForLead({
    rule,
    providers,
    lastRotatedProviderId: first.nextLastRotatedProviderId,
  });
  assert.equal(second.status, 'allocated');
  assert.deepEqual(
    second.selected.map((s) => s.providerId),
    [5, 8, 6],
  );
});

test('Service 3 assigns mandatory Providers 1 and 4 and rotates across 2, 3, 5, 6, 7, 8', () => {
  const rule = SEED_SERVICES[2];
  const providers = makeProviders();
  let lastRotated: number | null = null;
  const pickedRotated: number[] = [];

  for (let i = 0; i < 6; i++) {
    const plan = selectProvidersForLead({ rule, providers, lastRotatedProviderId: lastRotated });
    assert.equal(plan.status, 'allocated');
    assert.equal(plan.selected.length, 3);
    assert.equal(plan.selected[0].providerId, 1);
    assert.equal(plan.selected[1].providerId, 4);
    pickedRotated.push(plan.selected[2].providerId);
    lastRotated = plan.nextLastRotatedProviderId;
  }

  assert.deepEqual(pickedRotated, [2, 3, 5, 6, 7, 8]);
});

test('marks pending_allocation with reason when mandatory provider quota is exhausted', () => {
  const rule = SEED_SERVICES[0];
  const providers = makeProviders({ 1: { leadsUsed: 10 } });

  const plan = selectProvidersForLead({ rule, providers, lastRotatedProviderId: null });
  assert.equal(plan.status, 'pending_allocation');
  assert.match(plan.reason, /Provider 1/);
  assert.match(plan.reason, /exhausted monthly quota/);
  assert.equal(plan.selected.length, 0);
});

test('marks pending_allocation when mandatory provider is inactive', () => {
  const rule = SEED_SERVICES[2];
  const providers = makeProviders({ 4: { isActive: false } });

  const plan = selectProvidersForLead({ rule, providers, lastRotatedProviderId: null });
  assert.equal(plan.status, 'pending_allocation');
  assert.match(plan.reason, /Provider 4 is inactive/);
});

test('never produces partial allocation when fewer than 2 pool providers are eligible', () => {
  const rule = SEED_SERVICES[0];
  const providers = makeProviders({
    2: { leadsUsed: 10 },
    3: { isActive: false },
  });

  const plan = selectProvidersForLead({ rule, providers, lastRotatedProviderId: null });
  assert.equal(plan.status, 'pending_allocation');
  assert.match(plan.reason, /need 2, found 1/);
  assert.equal(plan.selected.length, 0);
});

test('respects monthly quota across 10 consecutive Service 1 leads with no overselling', () => {
  const rule = SEED_SERVICES[0];
  const providers = makeProviders();
  let lastRotated: number | null = null;
  let allocatedCount = 0;
  let pendingCount = 0;

  for (let i = 0; i < 12; i++) {
    const plan = selectProvidersForLead({ rule, providers, lastRotatedProviderId: lastRotated });
    if (plan.status === 'allocated') {
      allocatedCount++;
      for (const s of plan.selected) {
        const p = providers.find((item) => item.id === s.providerId)!;
        p.leadsUsed += 1;
        assert.ok(p.leadsUsed <= p.monthlyQuota, `Provider ${p.id} exceeded quota`);
      }
      lastRotated = plan.nextLastRotatedProviderId;
    } else {
      pendingCount++;
    }
  }

  assert.equal(allocatedCount, 10);
  assert.equal(pendingCount, 2);
  assert.equal(providers[0].leadsUsed, 10);
});

test('normalizeMobileNumber strips punctuation and whitespace', () => {
  assert.equal(normalizeMobileNumber('999-999-9999'), '9999999999');
  assert.equal(normalizeMobileNumber(' +91 98765 43210 '), '919876543210');
});
