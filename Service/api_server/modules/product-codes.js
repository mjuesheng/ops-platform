'use strict';

const aliases = Object.freeze({
    hci: Object.freeze(['hci','hci_sec']),
    scp: Object.freeze(['scp','ske','ske_business']),
    acg: Object.freeze(['acg']),
});
const productCodes = Object.freeze(Object.keys(aliases));
function aliasesFor(product) {
    return Object.hasOwn(aliases, product) ? aliases[product] : [];
}
function canonicalProduct(value) {
    const code = String(value || '').trim().toLowerCase();
    return productCodes.find(product => aliases[product].includes(code)) || null;
}
module.exports = { productCodes, canonicalProduct, aliasesFor };
