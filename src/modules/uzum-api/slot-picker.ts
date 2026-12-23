export interface TimeSlot {
  timeFrom: number;
  timeTo: number;
}

export interface SlotWindow {
  /** Hozirdan kamida shuncha soat keyin boshlanishi kerak. */
  minLeadHours: number;
  /** Hozirdan ko'pi bilan shuncha kun ichida boshlanishi kerak. */
  maxDays: number;
}

const HOUR = 60 * 60 * 1000;

/**
 * Bron qilsa bo'ladigan slotlar, eng yaqini birinchi.
 * Uzum bo'sh joy qolmaganda ham ~1 yil keyingi "soxta" slotni qaytaradi, shuning uchun maxDays shart.
 */
export function pickSlots(slots: TimeSlot[], window: SlotWindow, now = Date.now()): TimeSlot[] {
  const earliest = now + window.minLeadHours * HOUR;
  const latest = now + window.maxDays * 24 * HOUR;
  return slots
    .filter((s) => s.timeFrom >= earliest && s.timeFrom <= latest)
    .sort((a, b) => a.timeFrom - b.timeFrom);
}

/** Kabinet sanani "DD.MM.YYYY" ko'rinishida beradi, rasmiy API esa ISO qaytarishi mumkin. */
export function parseUzumDate(value: string): number {
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(value)) return Date.parse(value);
  const [day, month, year] = value.split('.').map(Number);
  return Date.UTC(year, month - 1, day);
}

/** Avtomatik bron faqat yangi, hali hech qachon slot olmagan nakladnoylarga tegadi. */
export function needsAutoSlot(invoice: any, maxAgeDays: number, now = Date.now()): boolean {
  return (
    invoice?.invoiceStatus?.value === 'CREATED' &&
    !invoice.timeSlotReservation &&
    now - parseUzumDate(invoice.dateCreated) <= (maxAgeDays + 1) * 24 * HOUR
  );
}
