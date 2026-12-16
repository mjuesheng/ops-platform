/* Production test instance: serve the app under a path prefix behind a reverse proxy. */
(function () {
    'use strict';
    var BASE = '/test';
    window.__OPS_BASE__ = BASE;

    function rewrite(value) {
        if (!value) return value;
        try {
            var url = new URL(value, location.href);
            if (url.origin !== location.origin) return value;
            if (url.pathname.indexOf(BASE + '/') === 0) return value;
            if (/^\/(api|reports)(\/|$)/.test(url.pathname)) {
                return BASE + url.pathname + url.search + url.hash;
            }
        } catch (e) { /* keep original */ }
        return value;
    }

    var nativeFetch = window.fetch;
    if (nativeFetch) {
        window.fetch = function (input, init) {
            try {
                if (typeof input === 'string') {
                    input = rewrite(input);
                } else if (input instanceof Request) {
                    var next = rewrite(input.url);
                    if (next !== input.url) input = new Request(next, input);
                }
            } catch (e) { /* keep original */ }
            return nativeFetch.call(this, input, init);
        };
    }

    var xhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
        var args = Array.prototype.slice.call(arguments);
        if (typeof url === 'string') args[1] = rewrite(url);
        return xhrOpen.apply(this, args);
    };

    if (window.EventSource) {
        var NativeEventSource = window.EventSource;
        window.EventSource = function (url, options) {
            return new NativeEventSource(rewrite(url), options);
        };
        window.EventSource.prototype = NativeEventSource.prototype;
    }

    var nativeOpen = window.open;
    window.open = function (url) {
        var args = Array.prototype.slice.call(arguments);
        if (typeof url === 'string') args[0] = rewrite(url);
        return nativeOpen.apply(this, args);
    };
})();
