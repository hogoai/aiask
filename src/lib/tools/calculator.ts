/** Bounded fixed-point arithmetic for application supplied values. No expression evaluation. */
export type Decimal = { coefficient: bigint; scale: number };
export type FinancialLineInput = {
  quantity?: string | number | null;
  unitPrice?: string | number | null;
  printedAmount?: string | number | null;
  adjustment?: "discount" | "deposit" | "return" | "rounding";
};
export type TaxableAmount = { amount: string | number; ratePercent: string | number };
export type FinancialLineResult = {
  quantity: Decimal | null;
  unitPrice: Decimal | null;
  printedAmount: Decimal | null;
  calculatedAmount: Decimal | null;
  discrepancy: boolean;
};
export type FinancialValidation = {
  lines: FinancialLineResult[];
  printedLineTotal: Decimal | null;
  calculatedLineTotal: Decimal | null;
  net: Decimal | null;
  vat: Decimal | null;
  gross: Decimal | null;
  calculatedVat: Decimal | null;
  netPlusVat: Decimal | null;
  netVatGrossMatches: boolean | null;
  lineGrossMatches: boolean | null;
};

const MAX_SCALE = 8;
const MAX_DIGITS = 30;
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TEN = BigInt(10);

function pow10(scale: number) { return TEN ** BigInt(scale); }
function checked(value: Decimal): Decimal {
  if (!Number.isInteger(value.scale) || value.scale < 0 || value.scale > MAX_SCALE || value.coefficient.toString().replace(/^-/, "").length > MAX_DIGITS)
    throw new RangeError("Decimal value is outside the supported range.");
  return value;
}
function align(left: Decimal, right: Decimal): [bigint, bigint, number] {
  const scale = Math.max(left.scale, right.scale);
  return [left.coefficient * pow10(scale - left.scale), right.coefficient * pow10(scale - right.scale), scale];
}

export function parseDecimal(value: string | number | null | undefined): Decimal | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  }
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw.length > 100) return null;
  const match = /^([+-]?)(\d{1,30})(?:\.(\d{1,8}))?$/.exec(raw);
  if (!match) return null;
  const fraction = match[3] ?? "";
  const result = { coefficient: BigInt((match[2] + fraction).replace(/^0+(?=\d)/, "")) * (match[1] === "-" ? -ONE : ONE), scale: fraction.length };
  try { return checked(result); } catch { return null; }
}

/** "7,71 EUR/1 M2" is 7,71 and "579,6 m²" is 579,6: digits that belong to a unit are not part of the number. */
function withoutUnits(text: string) {
  return text.replace(/(\d[^/]*?)\s*(?:\/|\b(?:per|pro|je)\b|每).*$/iu, "$1")
    .replace(/(?<!\p{L})(?:[mcdk]?m|qm|ft|in)\s?[23](?!\d)/giu, "");
}

/** Parse a printed currency/amount string with German or English separators. */
export function parseCurrencyAmount(raw: string | number | null | undefined): Decimal | null {
  if (typeof raw === "number") return parseDecimal(raw);
  if (typeof raw !== "string" || raw.length > 100) return null;
  let text = withoutUnits(raw.normalize("NFKC")).trim();
  const negative = /^\s*\(.*\)\s*$/.test(text) || /^\s*-/.test(text);
  text = text.replace(/[()]/g, "").replace(/[^\d.,]/g, "");
  if (!/\d/.test(text)) return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? "," : ".";
    const group = decimal === "," ? "." : ",";
    text = text.split(group).join("");
    if (decimal === ",") text = text.replace(",", ".");
  } else if (comma >= 0) {
    const tail = text.length - comma - 1;
    text = tail === 3 && comma > 0 ? text.replace(/,/g, "") : text.replace(",", ".");
  } else if (dot >= 0) {
    const tail = text.length - dot - 1;
    if (tail === 3 && dot > 0) text = text.replace(/\./g, "");
  }
  const parsed = parseDecimal(text);
  return parsed && negative ? { ...parsed, coefficient: parsed.coefficient < ZERO ? parsed.coefficient : -parsed.coefficient } : parsed;
}

export function add(left: Decimal, right: Decimal): Decimal {
  const [a, b, scale] = align(left, right);
  return checked({ coefficient: a + b, scale });
}
export function subtract(left: Decimal, right: Decimal): Decimal {
  return add(left, { ...right, coefficient: -right.coefficient });
}
export function multiply(left: Decimal, right: Decimal): Decimal {
  const scale = left.scale + right.scale;
  const raw = { coefficient: left.coefficient * right.coefficient, scale };
  if (scale <= MAX_SCALE) return checked(raw);
  const divisor = pow10(scale - MAX_SCALE);
  const absolute = raw.coefficient < ZERO ? -raw.coefficient : raw.coefficient;
  let rounded = absolute / divisor;
  if ((absolute % divisor) * BigInt(2) >= divisor) rounded += ONE;
  return checked({ coefficient: raw.coefficient < ZERO ? -rounded : rounded, scale: MAX_SCALE });
}
export function divide(left: Decimal, right: Decimal, precision = 2): Decimal {
  if (right.coefficient === ZERO) throw new RangeError("Division by zero.");
  if (!Number.isInteger(precision) || precision < 0 || precision > MAX_SCALE) throw new RangeError("Unsupported precision.");
  const exponent = precision + right.scale - left.scale;
  const numerator = exponent >= 0 ? left.coefficient * pow10(exponent) : left.coefficient;
  const denominator = exponent >= 0 ? right.coefficient : right.coefficient * pow10(-exponent);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder === ZERO ? quotient : quotient + ((numerator < ZERO) !== (denominator < ZERO) ? -ONE : ONE) *
    ((remainder < ZERO ? -remainder : remainder) * BigInt(2) >= (denominator < ZERO ? -denominator : denominator) ? ONE : ZERO);
  return checked({ coefficient: rounded, scale: precision });
}
export function percentageOf(amount: Decimal, ratePercent: Decimal): Decimal {
  return divide(multiply(amount, ratePercent), { coefficient: BigInt(100), scale: 0 }, 2);
}
export function discountAmount(amount: Decimal, discountPercent: Decimal): Decimal {
  return percentageOf(amount, discountPercent);
}
export function lineItemTotal(quantity: Decimal, unitPrice: Decimal): Decimal {
  return roundCurrency(multiply(quantity, unitPrice));
}
export function reconcileNetVatGross(net: Decimal, vat: Decimal, gross: Decimal) {
  const expectedGross = roundCurrency(add(net, vat));
  return { expectedGross, matches: expectedGross.coefficient === roundCurrency(gross).coefficient };
}
export function calculateVatByRate(rows: readonly TaxableAmount[]) {
  const grouped = new Map<string, { rate: Decimal; taxable: Decimal; tax: Decimal }>();
  for (const row of rows.slice(0, 120)) {
    const amount = parseCurrencyAmount(row.amount);
    const rate = parseCurrencyAmount(row.ratePercent);
    if (!amount || !rate || rate.coefficient < ZERO || rate.coefficient > BigInt(10000) * pow10(rate.scale)) continue;
    const key = formatDecimal(rate);
    const prior = grouped.get(key) ?? { rate, taxable: { coefficient: ZERO, scale: 0 }, tax: { coefficient: ZERO, scale: 0 } };
    const tax = percentageOf(amount, rate);
    grouped.set(key, { rate, taxable: roundCurrency(add(prior.taxable, amount)), tax: roundCurrency(add(prior.tax, tax)) });
  }
  return [...grouped.values()].map(item => ({ ratePercent: item.rate, taxableAmount: item.taxable, taxAmount: item.tax }));
}
export function roundCurrency(value: Decimal): Decimal {
  if (value.scale <= 2) return { ...value, coefficient: value.coefficient * pow10(2 - value.scale), scale: 2 };
  const divisor = pow10(value.scale - 2);
  const absolute = value.coefficient < ZERO ? -value.coefficient : value.coefficient;
  let rounded = absolute / divisor;
  if ((absolute % divisor) * BigInt(2) >= divisor) rounded += ONE;
  return checked({ coefficient: value.coefficient < ZERO ? -rounded : rounded, scale: 2 });
}
export function formatDecimal(value: Decimal, minimumScale = 0): string {
  const fixed = value.scale < minimumScale
    ? { coefficient: value.coefficient * pow10(minimumScale - value.scale), scale: minimumScale }
    : value;
  const negative = fixed.coefficient < ZERO;
  const digits = (negative ? -fixed.coefficient : fixed.coefficient).toString().padStart(fixed.scale + 1, "0");
  const whole = fixed.scale ? digits.slice(0, -fixed.scale) : digits;
  const fraction = fixed.scale ? digits.slice(-fixed.scale) : "";
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}
export function decimalNumber(value: Decimal): number { return Number(formatDecimal(value)); }

export function sum(values: readonly Decimal[]): Decimal {
  return values.reduce((total, value) => add(total, value), { coefficient: ZERO, scale: 0 });
}

export function validateFinancialValues(input: {
  lines?: readonly FinancialLineInput[];
  net?: string | number | null;
  vat?: string | number | null;
  gross?: string | number | null;
  vatRatePercent?: string | number | null;
  adjustments?: readonly { amount: string | number; kind: "discount" | "deposit" | "return" | "rounding" }[];
}): FinancialValidation {
  const lines = (input.lines ?? []).slice(0, 120).map(line => {
    const quantity = parseCurrencyAmount(line.quantity);
    const unitPrice = parseCurrencyAmount(line.unitPrice);
    const printedAmount = parseCurrencyAmount(line.printedAmount);
    const raw = quantity && unitPrice ? roundCurrency(multiply(quantity, unitPrice)) : null;
    const calculatedAmount = raw && ["discount", "deposit", "return"].includes(line.adjustment ?? "")
      ? { ...raw, coefficient: raw.coefficient < ZERO ? raw.coefficient : -raw.coefficient } : raw;
    const discrepancy = !!(printedAmount && calculatedAmount &&
      subtract(roundCurrency(printedAmount), calculatedAmount).coefficient !== ZERO);
    return { quantity, unitPrice, printedAmount, calculatedAmount, discrepancy };
  });
  const printedValues = lines.map(line => line.printedAmount);
  const calculatedValues = lines.map(line => line.calculatedAmount);
  const printedLineTotal = lines.length && printedValues.every((value): value is Decimal => value !== null)
    ? roundCurrency(sum(printedValues as Decimal[])) : null;
  const calculatedLineTotal = lines.length && calculatedValues.every((value): value is Decimal => value !== null)
    ? roundCurrency(sum(calculatedValues as Decimal[])) : null;
  const net = input.net === null || input.net === undefined ? null : parseCurrencyAmount(input.net);
  const vat = input.vat === null || input.vat === undefined ? null : parseCurrencyAmount(input.vat);
  const gross = input.gross === null || input.gross === undefined ? null : parseCurrencyAmount(input.gross);
  const rate = input.vatRatePercent === null || input.vatRatePercent === undefined ? null : parseCurrencyAmount(input.vatRatePercent);
  const netPlusVat = net && vat ? roundCurrency(add(net, vat)) : null;
  const calculatedVat = net && rate ? percentageOf(net, rate) : null;
  let adjustedLineTotal = calculatedLineTotal;
  if (adjustedLineTotal && input.adjustments?.length) {
    for (const adjustment of input.adjustments.slice(0, 30)) {
      const amount = parseCurrencyAmount(adjustment.amount);
      if (!amount) continue;
      const signed = adjustment.kind === "discount" || adjustment.kind === "deposit" || adjustment.kind === "return"
        ? { ...amount, coefficient: -amount.coefficient } : amount;
      adjustedLineTotal = roundCurrency(add(adjustedLineTotal, signed));
    }
  }
  return { lines, printedLineTotal, calculatedLineTotal: adjustedLineTotal, net, vat, gross, calculatedVat, netPlusVat,
    netVatGrossMatches: netPlusVat && gross ? netPlusVat.coefficient === roundCurrency(gross).coefficient : null,
    lineGrossMatches: adjustedLineTotal && gross ? adjustedLineTotal.coefficient === roundCurrency(gross).coefficient : null };
}

/** Recognizes only one explicit bounded arithmetic expression in natural language. */
export function calculateArithmeticQuestion(question: string): string | null {
  const text = question.normalize("NFKC").trim();
  if (text.length > 200) return null;
  const match = /(?:^|[^\d])(-?\d{1,12}(?:[.,]\d{1,8})?)\s*([+*\/×x÷加减乘除-])\s*(-?\d{1,12}(?:[.,]\d{1,8})?)(?:\s*%\s*)?(?:[?？.!。\s]*)$/iu.exec(text);
  if (!match) return null;
  const left = parseCurrencyAmount(match[1]);
  const right = parseCurrencyAmount(match[3]);
  if (!left || !right) return null;
  const operator = match[2];
  try {
    const result = operator === "+" || operator === "加" ? add(left, right)
      : operator === "-" || operator === "减" ? subtract(left, right)
        : ["*", "×", "x", "乘"].includes(operator) ? multiply(left, right) : divide(left, right, 2);
    return formatDecimal(operator === "/" || operator === "÷" ? result : roundCurrency(result), 2);
  } catch { return null; }
}
