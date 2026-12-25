import { add, decimalNumber, formatDecimal, lineItemTotal, parseCurrencyAmount, roundCurrency, subtract } from "../tools/calculator";

const MEASURED = /(?<!\p{L})(?:[mcdk]?m[23²³]?|qm|cbm|lfm|kg|g|t|l|ml|to|std|h)(?!\p{L})/iu;

/**
 * "579,600 M2" is 579.6 and "1,000 pieces" may be a thousand. The printed amount
 * decides; without one, a measured unit with a comma means decimals.
 */
export function settleQuantity(quantity?: string, unitPrice?: string, amount?: string) {
  const shape = /^\s*(\d{1,3})([.,])(\d{3})(?![\d.,])/.exec(quantity?.normalize("NFKC") ?? "");
  if (!quantity || !shape) return quantity;
  const decimal = `${shape[1]}.${shape[3]}0`;
  const price = parseCurrencyAmount(unitPrice), printed = parseCurrencyAmount(amount);
  if (!price || !printed || !decimalNumber(price) || !decimalNumber(printed))
    return shape[2] === "," && MEASURED.test(quantity.slice(shape[0].length)) ? decimal : quantity;
  const target = Math.abs(decimalNumber(printed)), each = Math.abs(decimalNumber(price));
  const distance = (count: number) => Math.abs(count * each - target) / target;
  const asDecimal = distance(Number(decimal)), asThousands = distance(Number(shape[1] + shape[3]));
  return asDecimal < asThousands ? decimal : quantity;
}

export type SourceLineItem = { description: string; quantity?: string; unitPrice?: string; amount?: string };
export type LineValidationStatus = "matches" | "discrepancy" | "rounding" | "possible-adjustment" | "incomplete";
export type LineValidation = {
  index: number;
  status: LineValidationStatus;
  calculatedAmount: number | null;
  difference: number | null;
  differenceText: string | null;
  conflictingFields: Array<"quantity" | "unit price" | "printed amount">;
};

/**
 * Preserve receipt text while recognizing a single trailing footnote digit only
 * when the visible two-decimal amount independently agrees with qty × unit price.
 */
export function parseDocumentLineAmount(raw: string, quantityRaw?: string, unitPriceRaw?: string) {
  const parsed = parseCurrencyAmount(raw);
  const normalized = raw.normalize("NFKC").trim();
  const marker = /^(.+[.,]\d{2})\s*([0-9])\s*(?:€|EUR)?$/iu.exec(normalized);
  if (!marker || !quantityRaw || !unitPriceRaw) return { amount: parsed ? decimalNumber(parsed) : null };
  const prefix = parseCurrencyAmount(marker[1]);
  const quantity = parseCurrencyAmount(settleQuantity(quantityRaw, unitPriceRaw, marker[1]));
  const unitPrice = parseCurrencyAmount(unitPriceRaw);
  if (!prefix || !quantity || !unitPrice || roundCurrency(prefix).coefficient !== lineItemTotal(quantity, unitPrice).coefficient)
    return { amount: parsed ? decimalNumber(parsed) : null };
  return { amount: decimalNumber(roundCurrency(prefix)), ambiguousSourceText: raw.trim().slice(0, 100) };
}

const ADJUSTMENT_TERMS = /\b(?:discount|rebate|coupon|deposit|return|refund|rounding|voucher|promotion|deposit|pfand|rabatt|retoure|gutschrift|rabais|remise|arrondi)\b|(?:折扣|优惠|押金|退货|退款|找零|舍入)/iu;

export function validateDocumentLineItems(items: readonly SourceLineItem[]): LineValidation[] {
  return items.slice(0, 120).map((item, index) => {
    const quantity = parseCurrencyAmount(settleQuantity(item.quantity, item.unitPrice, item.amount));
    const unitPrice = parseCurrencyAmount(item.unitPrice);
    const parsedLineAmount = parseDocumentLineAmount(item.amount ?? "", item.quantity, item.unitPrice);
    const printedAmount = parsedLineAmount.amount === null ? null : parseCurrencyAmount(parsedLineAmount.amount);
    const calculated = quantity && unitPrice ? lineItemTotal(quantity, unitPrice) : null;
    if (!quantity || !unitPrice || !printedAmount || !calculated) return {
      index, status: "incomplete", calculatedAmount: calculated ? decimalNumber(calculated) : null,
      difference: null, differenceText: null, conflictingFields: [],
    };
    const delta = subtract(roundCurrency(printedAmount), calculated);
    const absolute = delta.coefficient < BigInt(0) ? -delta.coefficient : delta.coefficient;
    if (absolute === BigInt(0)) return { index, status: "matches", calculatedAmount: decimalNumber(calculated),
      difference: 0, differenceText: formatDecimal(delta, 2), conflictingFields: [] };
    if (ADJUSTMENT_TERMS.test(item.description)) return { index, status: "possible-adjustment", calculatedAmount: decimalNumber(calculated),
      difference: decimalNumber(delta), differenceText: formatDecimal(delta, 2), conflictingFields: ["quantity", "unit price", "printed amount"] };
    if (absolute <= BigInt(1)) return { index, status: "rounding", calculatedAmount: decimalNumber(calculated),
      difference: decimalNumber(delta), differenceText: formatDecimal(delta, 2), conflictingFields: ["quantity", "unit price", "printed amount"] };
    return { index, status: "discrepancy", calculatedAmount: decimalNumber(calculated), difference: decimalNumber(delta),
      differenceText: formatDecimal(delta, 2), conflictingFields: ["quantity", "unit price", "printed amount"] };
  });
}

export function documentLineDiscrepancies(items: readonly SourceLineItem[]) {
  return validateDocumentLineItems(items).filter(line => line.status === "discrepancy");
}

export function documentLineItemsNeedReanalysis(items: readonly SourceLineItem[], fields: Record<string, string> = {}) {
  if (documentLineDiscrepancies(items).length > 0) return true;
  const gross = parseCurrencyAmount(fields["gross amount"] ?? fields.total ?? fields.amount);
  if (!gross || gross.coefficient <= BigInt(0)) return false;
  const grossMinor = roundCurrency(gross).coefficient;
  // A line greater than the entire printed receipt may reflect a lost decimal
  // separator or tax marker. Keep its source text and request visual review.
  return items.some(item => {
    const printed = parseDocumentLineAmount(item.amount ?? "", item.quantity, item.unitPrice).amount;
    const parsed = printed === null ? null : parseCurrencyAmount(printed);
    return parsed !== null && roundCurrency(parsed).coefficient > grossMinor;
  });
}

/**
 * What is wrong with the line items of an invoice as a whole: none were read,
 * a row has no amount, or their sum is neither the net nor the gross amount.
 * null also means that no printed total is available for a comparison.
 */
export function lineItemsGap(items: readonly SourceLineItem[], fields: Record<string, string>): "missing" | "incomplete" | "difference" | null {
  const totals = [fields["net amount"] ?? fields.subtotal, fields["gross amount"] ?? fields.total ?? fields.amount]
    .map(raw => parseCurrencyAmount(raw)).filter(total => total !== null).map(total => roundCurrency(total).coefficient);
  if (!totals.length) return null;
  if (!items.length) return "missing";
  let sum = roundCurrency({ coefficient: BigInt(0), scale: 0 });
  for (const item of items) {
    const printed = parseDocumentLineAmount(item.amount ?? "", item.quantity, item.unitPrice).amount;
    const quantity = parseCurrencyAmount(settleQuantity(item.quantity, item.unitPrice, item.amount));
    const unitPrice = parseCurrencyAmount(item.unitPrice);
    const amount = printed !== null ? parseCurrencyAmount(printed) : quantity && unitPrice ? lineItemTotal(quantity, unitPrice) : null;
    if (!amount) return "incomplete";
    sum = add(sum, roundCurrency(amount));
  }
  const found = roundCurrency(sum).coefficient;
  // Net prices rounded line by line may differ from the total by a few cents.
  const tolerance = BigInt(Math.min(items.length, 5));
  return totals.some(total => (found > total ? found - total : total - found) <= tolerance) ? null : "difference";
}

export function lineItemsMatch(left: readonly SourceLineItem[], right: readonly SourceLineItem[]) {
  return JSON.stringify(left) === JSON.stringify(right);
}
