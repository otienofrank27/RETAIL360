export interface CustomerDisplayLine {
  name: string;
  quantity: number;
  unitPriceCents: number;
  discountCents: number;
  lineTotalCents: number;
}

export interface CustomerDisplayPayload {
  tenantId: string;
  businessName: string;
  branchName?: string;
  currency: string;
  state: 'idle' | 'checkout' | 'paid' | 'thank_you';
  items: CustomerDisplayLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paymentMethod?: string;
  receiptNo?: string;
  cashTenderedCents?: number;
  changeDueCents?: number;
  message: string;
  updatedAtIso: string;
}

const CHANNEL_PREFIX = 'retail360_customer_display_';
const STORAGE_PREFIX = 'retail360_display_state_';

export function publishCustomerDisplay(payload: CustomerDisplayPayload): boolean {
  try {
    window.localStorage.setItem(
      `${STORAGE_PREFIX}${payload.tenantId}`,
      JSON.stringify(payload),
    );
  } catch {
  }
  if (typeof BroadcastChannel === 'undefined') {
    return false;
  }
  try {
    const channel = new BroadcastChannel(`${CHANNEL_PREFIX}${payload.tenantId}`);
    channel.postMessage(payload);
    channel.close();
    return true;
  } catch {
    return false;
  }
}

export function loadLastCustomerDisplay(tenantId: string): CustomerDisplayPayload | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${tenantId}`);
    if (!raw) return null;
    return JSON.parse(raw) as CustomerDisplayPayload;
  } catch {
    return null;
  }
}

export function subscribeCustomerDisplay(
  tenantId: string,
  onUpdate: (payload: CustomerDisplayPayload) => void,
): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === `${STORAGE_PREFIX}${tenantId}` && e.newValue) {
      try {
        onUpdate(JSON.parse(e.newValue) as CustomerDisplayPayload);
      } catch {
      }
    }
  };
  window.addEventListener('storage', onStorage);

  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(`${CHANNEL_PREFIX}${tenantId}`);
      channel.onmessage = (evt: MessageEvent<CustomerDisplayPayload>) => {
        if (evt.data && evt.data.tenantId === tenantId) {
          onUpdate(evt.data);
        }
      };
    } catch {
      channel = null;
    }
  }

  return () => {
    window.removeEventListener('storage', onStorage);
    if (channel) {
      channel.close();
    }
  };
}
