window.PlatformMonitor = {
    open(clusterIp) {
        window.dispatchEvent(new CustomEvent('dfx-monitor-open', { detail: { clusterIp } }));
    }
};
