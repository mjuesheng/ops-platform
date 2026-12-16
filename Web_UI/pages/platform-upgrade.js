window.PlatformUpgrade = {
    open(clusterIp) {
        window.ConsoleRouter.go('upgrades', clusterIp ? { tab: 'create', env: clusterIp } : undefined);
    }
};
