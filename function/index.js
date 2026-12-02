/**
 * Точка входа Yandex Cloud Function (CommonJS).
 *
 * Реализация лежит в handler.mjs и подключается динамическим импортом:
 * так функция одинаково запускается и в окружении, где ES-модули
 * поддерживаются, и там, где точка входа читается как CommonJS.
 */

let impl = null;

module.exports.handler = async (event, context) => {
  if (!impl) impl = await import('./handler.mjs');
  return impl.handler(event, context);
};
