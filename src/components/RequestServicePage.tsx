import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, AlertCircle, Clock, ArrowRight } from 'lucide-react';
import { fetchServices, submitEnquiry } from '../lib/api.ts';
import type { ServiceInfo } from '../types.ts';

interface RequestServicePageProps {
  onNavigate: (path: string) => void;
}

interface SubmissionOutcome {
  kind: 'allocated' | 'pending' | 'error';
  message: string;
  leadId?: number;
  serviceName?: string;
  mobileNumber?: string;
  pendingReason?: string | null;
  assignments?: Array<{
    providerId: number;
    providerName: string;
    role: string;
    notificationStatus: string;
  }>;
}

export function RequestServicePage({ onNavigate }: RequestServicePageProps) {
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [loadingServices, setLoadingServices] = useState(true);

  const [customerName, setCustomerName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [city, setCity] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [description, setDescription] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<SubmissionOutcome | null>(null);

  useEffect(() => {
    let active = true;
    fetchServices()
      .then((res) => {
        if (active) setServices(res.services);
      })
      .catch(() => {
        if (active) setServices([]);
      })
      .finally(() => {
        if (active) setLoadingServices(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function validateClient(): boolean {
    const errors: Record<string, string> = {};
    if (customerName.trim().length < 2) {
      errors.customerName = 'Enter customer name (at least 2 characters).';
    }
    const digits = mobileNumber.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      errors.mobileNumber = 'Enter a valid 10 to 15 digit mobile number.';
    }
    if (city.trim().length < 2) {
      errors.city = 'Enter city name.';
    }
    if (!serviceId) {
      errors.serviceId = 'Select a service type.';
    }
    if (description.trim().length < 5) {
      errors.description = 'Describe your requirement (at least 5 characters).';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setOutcome(null);
    if (!validateClient()) return;

    setSubmitting(true);
    try {
      const res = await submitEnquiry({
        customerName: customerName.trim(),
        mobileNumber: mobileNumber.trim(),
        city: city.trim(),
        serviceId: Number(serviceId),
        description: description.trim(),
      });

      if (res.lead.status === 'allocated') {
        setOutcome({
          kind: 'allocated',
          message: res.message,
          leadId: res.lead.id,
          serviceName: res.lead.serviceName,
          mobileNumber: res.lead.mobileNumber,
          assignments: res.assignments,
        });
      } else {
        setOutcome({
          kind: 'pending',
          message: res.message,
          leadId: res.lead.id,
          serviceName: res.lead.serviceName,
          mobileNumber: res.lead.mobileNumber,
          pendingReason: res.lead.pendingReason,
        });
      }

      setCustomerName('');
      setMobileNumber('');
      setCity('');
      setServiceId('');
      setDescription('');
      setFieldErrors({});

      // Refresh live rotation cursors
      fetchServices()
        .then((svc) => setServices(svc.services))
        .catch(() => undefined);
    } catch (err) {
      setOutcome({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to submit enquiry.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <div className="mb-8 max-w-2xl">
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
          Request a Service
        </h1>
        <p className="mt-2.5 text-base text-slate-600 leading-relaxed">
          Submit your requirement once. Prowider saves your enquiry in PostgreSQL and automatically delivers it to three eligible providers according to service allocation rules.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 sm:p-8">
          <h2 className="text-lg font-semibold text-slate-900 mb-6">Customer Enquiry Form</h2>

          {outcome && (
            <div
              role="status"
              className={`mb-6 p-4 rounded-md border text-sm ${
                outcome.kind === 'allocated'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                  : outcome.kind === 'pending'
                    ? 'bg-amber-50 border-amber-200 text-amber-950'
                    : 'bg-rose-50 border-rose-200 text-rose-950'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {outcome.kind === 'allocated' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                ) : outcome.kind === 'pending' ? (
                  <Clock className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-700 mt-0.5 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{outcome.message}</p>
                  {outcome.leadId && (
                    <p className="mt-1 text-xs font-mono tabular-nums opacity-85">
                      Lead #{outcome.leadId} · {outcome.serviceName} · {outcome.mobileNumber}
                    </p>
                  )}
                  {outcome.assignments && outcome.assignments.length > 0 && (
                    <ul className="mt-3 divide-y divide-emerald-200/70 border-t border-emerald-200/70">
                      {outcome.assignments.map((a) => (
                        <li
                          key={a.providerId}
                          className="py-1.5 flex items-center justify-between text-xs gap-4"
                        >
                          <span className="font-medium text-emerald-950">{a.providerName}</span>
                          <span className="text-emerald-800 capitalize">
                            {a.role} · Notification {a.notificationStatus}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {outcome.kind !== 'error' && (
                    <button
                      type="button"
                      onClick={() => onNavigate('/dashboard')}
                      className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold underline underline-offset-2 hover:opacity-80"
                    >
                      View on Provider Dashboard
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label
                  htmlFor="customer-name"
                  className="block text-sm font-medium text-slate-800 mb-1.5"
                >
                  Customer Name
                </label>
                <input
                  id="customer-name"
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="e.g. Aarav Mehta"
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
                {fieldErrors.customerName && (
                  <p className="mt-1 text-xs text-rose-700">{fieldErrors.customerName}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="mobile-number"
                  className="block text-sm font-medium text-slate-800 mb-1.5"
                >
                  Mobile Number
                </label>
                <input
                  id="mobile-number"
                  type="tel"
                  value={mobileNumber}
                  onChange={(e) => setMobileNumber(e.target.value)}
                  placeholder="e.g. 9999999999"
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
                {fieldErrors.mobileNumber && (
                  <p className="mt-1 text-xs text-rose-700">{fieldErrors.mobileNumber}</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label htmlFor="city" className="block text-sm font-medium text-slate-800 mb-1.5">
                  City
                </label>
                <input
                  id="city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Bengaluru"
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
                {fieldErrors.city && (
                  <p className="mt-1 text-xs text-rose-700">{fieldErrors.city}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="service-type"
                  className="block text-sm font-medium text-slate-800 mb-1.5"
                >
                  Service Type
                </label>
                <select
                  id="service-type"
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                >
                  <option value="">Select a service...</option>
                  {services.map((svc) => (
                    <option key={svc.id} value={String(svc.id)}>
                      {svc.name}
                    </option>
                  ))}
                  {services.length === 0 && (
                    <>
                      <option value="1">Service 1</option>
                      <option value="2">Service 2</option>
                      <option value="3">Service 3</option>
                    </>
                  )}
                </select>
                {fieldErrors.serviceId && (
                  <p className="mt-1 text-xs text-rose-700">{fieldErrors.serviceId}</p>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="description"
                className="block text-sm font-medium text-slate-800 mb-1.5"
              >
                Description of the Requirement
              </label>
              <textarea
                id="description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Summarize timeline, scope, and specific expectations for the service providers..."
                className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 resize-y"
              />
              {fieldErrors.description && (
                <p className="mt-1 text-xs text-rose-700">{fieldErrors.description}</p>
              )}
            </div>

            <div className="pt-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-xs text-slate-500">
                Same mobile number is allowed once per service, enforced at database level.
              </p>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 px-6 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {submitting ? 'Submitting Enquiry...' : 'Submit Enquiry'}
              </button>
            </div>
          </form>
        </section>

        <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
          <h2 className="text-lg font-semibold text-slate-900">Allocation Rules</h2>
          <p className="mt-1 text-sm text-slate-600">
            Every enquiry goes to exactly 3 distinct active providers within their monthly quota of 10 leads.
          </p>

          <div className="mt-5 divide-y divide-slate-200 border-t border-slate-200">
            {loadingServices ? (
              <div className="py-6 text-sm text-slate-500">Loading service rules...</div>
            ) : (
              services.map((svc) => (
                <div key={svc.id} className="py-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="text-sm font-semibold text-slate-900">{svc.name}</h3>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      Rotations: {svc.rotationCursor}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    Mandatory:{' '}
                    <span className="font-medium text-slate-900">
                      {svc.mandatoryProviderIds.map((id) => `Provider ${id}`).join(', ')}
                    </span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    Pool:{' '}
                    <span className="font-medium text-slate-900">
                      {svc.poolProviderIds.map((id) => `P${id}`).join(', ')}
                    </span>
                  </p>
                  <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                    Last rotated:{' '}
                    {svc.lastRotatedProviderId
                      ? `Provider ${svc.lastRotatedProviderId}`
                      : 'None yet'}
                  </p>
                </div>
              ))
            )}
          </div>

          <div className="mt-2 pt-4 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
            <p className="font-medium text-slate-800">Duplicate Enquiry Policy</p>
            <p>
              9999999999 for Service 1 is allowed. 9999999999 for Service 2 is allowed. Submitting 9999999999 for Service 1 a second time is rejected by PostgreSQL.
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
