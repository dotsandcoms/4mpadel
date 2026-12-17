// Both workbooks use current registrations for sales and the historical 4M
// receipts sheet for refunds, including players omitted from the organiser list.
export function addEventFeeRows(paymentRow, paid4MRow, settlement, receipts) {
    const addFee = (label, baseRow, bps, amount) => {
        const row = paymentRow(label, bps / 10000, null);
        row.getCell(2).numFmt = bps % 100 ? '0.00%' : '0%';
        row.getCell(3).value = { formula: `-ROUND(C${baseRow.number}*B${row.number},2)`, result: 0 - amount };
        return row;
    };
    const salesFee = addFee('4M fee on entry sales', paid4MRow, settlement.commissionBps, settlement.entryCommission);
    const refunds = paymentRow('Completed entry refunds via 4M', null, receipts?.length
        ? { formula: `'4M receipts'!G${receipts.length + 2}`, result: settlement.refundFeeBase }
        : settlement.refundFeeBase);
    const refundFee = addFee('4M fee on refunds', refunds, settlement.refundFeeBps, settlement.refundCommission);
    return paymentRow('Total 4M fees', null, {
        formula: `SUM(C${salesFee.number},C${refundFee.number})`, result: 0 - settlement.commission,
    });
}
