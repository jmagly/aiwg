// Also used by the standalone capture and direct-launch runtimes.
export function isVeniceModel(provider, model) {
  return provider?.toLowerCase() === 'venice' || /^venice\//i.test(model ?? '');
}

export function requiresWorkerReceipt(selected) {
  return selected?.permissions?.receipts === 'required' || selected?.usageLogRequired === true
    || isVeniceModel(selected?.inferenceProvider, selected?.model);
}
