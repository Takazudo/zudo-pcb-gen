// Only boundary adapters deal in source units. Never round via binary floats.
declare const unit: unique symbol;
export type Nm = number & { readonly [unit]: "nm" };
export type Microdegrees = number & { readonly [unit]: "udeg" };
export type Point<Frame extends "board" | "sheet" | "local"> = Readonly<{
  frame: Frame;
  x: Nm;
  y: Nm;
}>;

export function nm(value: number): Nm {
  if (!Number.isSafeInteger(value)) throw new RangeError("Expected safe integer nm");
  return (value === 0 ? 0 : value) as Nm;
}

export function mmToNm(decimal: string): Nm {
  if (typeof decimal !== "string" || !/^-?(0|[1-9]\d{0,9})(\.\d{1,6})?$/.test(decimal)) {
    throw new RangeError("Expected decimal mm with up to six fractional digits");
  }
  const [whole, part = ""] = decimal.replace(/^-/, "").split(".");
  const magnitude = Number(whole) * 1_000_000 + Number(part.padEnd(6, "0"));
  return nm(decimal.startsWith("-") ? -magnitude : magnitude);
}

export function nmToMm(length: Nm): string {
  const digits = String(Math.abs(nm(length))).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return (length < 0 ? "-" : "") + digits.slice(0, -6) + (fraction ? "." + fraction : "");
}

export function clockwise(value: number): Microdegrees {
  if (!Number.isSafeInteger(value)) throw new RangeError("Expected integer microdegrees");
  return ((value % 360_000_000 + 360_000_000) % 360_000_000) as Microdegrees;
}
