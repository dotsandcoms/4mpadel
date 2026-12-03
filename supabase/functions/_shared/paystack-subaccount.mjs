export async function readPaystackSubaccount({ code, domain, secret, requireVerified, fetchGateway = fetch }) {
    if (typeof code !== 'string' || !/^ACCT_[a-z0-9]{6,60}$/i.test(code)) {
        throw new Error('Enter a Paystack subaccount code starting with ACCT_.');
    }
    const response = await fetchGateway(`https://api.paystack.co/subaccount/${encodeURIComponent(code)}`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    const account = result?.data;
    if (!response.ok || !result.status || account?.subaccount_code !== code || account?.domain !== domain) {
        throw new Error('This subaccount was not found in the current Paystack environment.');
    }
    if (![true, 1].includes(account.active) || account.currency !== 'ZAR'
        || account.percentage_charge == null || Number(account.percentage_charge) !== 0 || !account.account_name
        || !Number.isSafeInteger(Number(account.id)) || Number(account.id) <= 0) {
        throw new Error('Use an active ZAR subaccount with the 4M share set to 0%.');
    }
    if (requireVerified && domain === 'live' && account.is_verified !== true) {
        throw new Error('Verify this payout subaccount in Paystack before enabling routing.');
    }
    return {
        code,
        providerId: Number(account.id),
        domain,
        businessName: String(account.business_name || account.account_name),
        accountHolder: String(account.account_name),
        bankName: String(account.settlement_bank || ''),
        lastFour: String(account.account_number || '').match(/\d{4}$/)?.[0] || null,
        verified: account.is_verified === true,
    };
}
