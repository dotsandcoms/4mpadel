export function isRetryableAuthError(error) {
    return error?.name === 'AbortError'
        || error?.name === 'TimeoutError'
        || error?.name === 'AuthRetryableFetchError'
        || error?.isAcquireTimeout === true
        || error?.status >= 500
        || error?.code === '57014'
        || /^(?:AbortError|TimeoutError):/i.test(error?.message ?? '')
        || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message));
}

export function authErrorMessage(error) {
    if (isRetryableAuthError(error)) {
        return 'Sign-in is temporarily unavailable. Please wait a moment and try again.';
    }
    return error?.message || 'Unable to sign in. Please try again.';
}
