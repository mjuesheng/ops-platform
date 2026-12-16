// Each editable schedule has an independent row id for the same person and period.
async function mapsForProducts(rows, read) {
    const maps = new Map();
    for (const product of new Set(rows.map(row => row.product_code || ''))) {
        maps.set(product, await read(product));
    }
    return maps;
}

module.exports = { mapsForProducts };
