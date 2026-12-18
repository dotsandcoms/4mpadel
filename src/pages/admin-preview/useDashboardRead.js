import { useState, useEffect } from 'react';

export default function useDashboardRead(load) {
    const [attempt, retry] = useState(0);
    const [reply, setReply] = useState(null);
    const current = reply?.load === load && reply?.attempt === attempt ? reply : null;
    useEffect(() => {
        if (!load) return;
        const controller = new AbortController();
        load(controller.signal).then(value => {
            if (!controller.signal.aborted) setReply({ load, attempt, value });
        }).catch(() => {
            if (!controller.signal.aborted) setReply({ load, attempt, failed: true });
        });
        return () => controller.abort();
    }, [load, attempt]);
    return { value: current?.value, failed: current?.failed, loading: Boolean(load && !current), retry: () => retry(previous => previous + 1) };
}
