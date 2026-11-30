'use strict';
// Precio de la API de Anthropic en USD por millón de tokens: [entrada, salida, lectura de caché como parte del precio de entrada].
// Fuente: tabla de modelos de la referencia de la API (2026-11-03). Lo que no está aquí no se valora: es mejor no mostrar nada que inventar un dato.
// Es el equivalente a precio de API de lo que leyó y escribió la conversación; con una suscripción no es lo que se paga.
const PRICES = {
  'claude-fable-5-2': [8, 40, 0.025], 'claude-mythos-5-2': [8, 40, 0.025],
  'claude-fable-5-1': [10, 50, 0.025], 'claude-mythos-5-1': [10, 50, 0.025],
  'claude-fable-5': [10, 50, 0.1],
  'claude-opus-5-5': [4, 20, 0.05], 'claude-opus-5': [5, 25, 0.1],
  'claude-opus-4-8': [5, 25, 0.1], 'claude-opus-4-7': [5, 25, 0.1], 'claude-opus-4-6': [5, 25, 0.1],
  'claude-sonnet-5-5': [2, 10, 0.05], 'claude-sonnet-5': [2, 10, 0.1], 'claude-sonnet-4-6': [3, 15, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.1], 'claude-haiku-4-5': [1, 5, 0.1],
};
// Haiku 5.5 cobra más cuando la entrada de un mensaje pasa de 100 000 tokens.
const LONG = { 'claude-haiku-5-5': { over: 1e5, input: 0.5, output: 2.5 } };
const CACHE_WRITE_5M = 1.25, CACHE_WRITE_1H = 2, FAST = 2; // la escritura en caché cuesta 1,25× (5 min) o 2× (1 h); el modo rápido duplica el precio

/** «claude-opus-4-5-20251101» → «claude-opus-4-5» (los identificadores pueden llevar la fecha). */
const baseModel = (model) => String(model || '').replace(/-\d{8}$/, '');

/** USD de un mensaje: u = { i entrada, o salida, cc escritura en caché, c1 (de ella, de 1 h), cr lectura de caché, f modo rápido }. null si el modelo no tiene precio. */
function cost(model, u) {
  const id = baseModel(model), p = PRICES[id];
  if (!p) return null;
  let [input, output] = p;
  const long = LONG[id];
  if (long && u.i + u.cc + u.cr > long.over) { input = long.input; output = long.output; }
  const usd = (u.i * input + u.o * output + u.cr * input * p[2] + Math.max(0, u.cc - u.c1) * input * CACHE_WRITE_5M + u.c1 * input * CACHE_WRITE_1H) / 1e6;
  return u.f ? usd * FAST : usd;
}

module.exports = { PRICES, cost, baseModel };
