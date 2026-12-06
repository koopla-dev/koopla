// The shop's own refunds, which the quickstart sample calls.
export const refunds = {
  created: [] as { orderId: string; reason?: string | undefined }[],

  create(input: { orderId: string; reason?: string | undefined }): {
    refundId: string;
  } {
    this.created.push(input);
    return { refundId: `rf_${String(this.created.length)}` };
  },
};
