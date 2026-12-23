'use strict';

// 产品目录：HCI 与 SCP 合并为 HCI&SCP（内部编码沿用 hci），新增托管云与 ACG。
const names = Object.freeze({
    hci: 'HCI&SCP',
    hosted_cloud: '托管云',
    acg: 'ACG',
});
const aliases = Object.freeze({
    hci: Object.freeze(['hci','hci_sec','scp','ske','ske_business']),
    hosted_cloud: Object.freeze(['hosted_cloud']),
    acg: Object.freeze(['acg']),
});
const productCodes = Object.freeze(Object.keys(aliases));
function aliasesFor(product) {
    return Object.hasOwn(aliases, product) ? aliases[product] : [];
}
function nameFor(product) {
    return names[product] || product.toUpperCase();
}
function canonicalProduct(value) {
    const code = String(value || '').trim().toLowerCase();
    return productCodes.find(product => aliases[product].includes(code)) || null;
}
module.exports = { productCodes, canonicalProduct, aliasesFor, nameFor };
