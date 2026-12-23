// Both switches must be enabled to expose experimental workbook operations.
// The server switch is deliberately unavailable in browser bundles.
export function spreadsheetServerEnabled() {
  return process.env.AIASK_EXPERIMENTAL_SPREADSHEETS === "true" &&
    process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS === "true";
}

export function spreadsheetUIEnabled() {
  return process.env.NEXT_PUBLIC_AIASK_EXPERIMENTAL_SPREADSHEETS === "true";
}
