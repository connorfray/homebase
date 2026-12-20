// List prices for the cost meter (PROTOCOL.md section 8), read from .lab/prices.json.
// inPerM and outPerM are dollars per million tokens; cacheRead, cacheWrite5m and
// cacheWrite1h are multiples of the input price.

// The price entry for a model id, or null. A dated id such as
// "claude-opus-5-5-20261101" uses the entry of its longest matching prefix.
export function priceFor(prices, model) {
  if (typeof model !== 'string') return null;
  const ids = Object.keys(prices.models)
    .filter((id) => model === id || model.startsWith(`${id}-`))
    .sort((a, b) => b.length - a.length);
  return ids.length > 0 ? prices.models[ids[0]] : null;
}

// The most expensive entry, used for a model the table does not list: an unknown model
// is priced high and marked unreliable, never counted as free.
export function highestPrice(prices) {
  const entries = Object.values(prices.models);
  if (entries.length === 0) throw new Error('prices.json lists no model');
  return entries.reduce((a, b) => (b.outPerM > a.outPerM ? b : a));
}

// Dollars for one response's token counts:
// {input, output, cacheRead, cacheWrite5m, cacheWrite1h}.
export function costOf(tokens, price) {
  const inputUnits =
    tokens.input +
    tokens.cacheRead * price.cacheRead +
    tokens.cacheWrite5m * price.cacheWrite5m +
    tokens.cacheWrite1h * price.cacheWrite1h;
  return (inputUnits * price.inPerM + tokens.output * price.outPerM) / 1e6;
}
