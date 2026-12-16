// ==================== API配置 ====================
// API_BASE 优先级：配置文件 > 当前页面URL
(function() {
    // 默认使用当前页面的origin作为API基础地址
    const DEFAULT_API_BASE = window.location.origin;

    // 从配置文件获取API_BASE（如果存在）
    let configApiBase = null;

    // 尝试从meta标签读取配置（可在HTML中设置）
    const metaApiBase = document.querySelector('meta[name="api-base"]');
    if (metaApiBase && metaApiBase.content) {
        configApiBase = metaApiBase.content;
    }

    // 最终API_BASE：配置值 > 当前页面origin
    window.API_BASE = configApiBase || DEFAULT_API_BASE;
})();
