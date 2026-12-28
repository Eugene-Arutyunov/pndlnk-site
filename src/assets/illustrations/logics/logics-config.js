/**
 * Конфигурация иллюстрации logics: три логики артефакта —
 * цепочка (chain), мастерская (shop), сеть (net).
 * Система координат модели — 1500×1000 (формат 3:2).
 */

const LOGICS = ['chain', 'shop', 'net'];

export function parseLogicsConfig(container) {
  const config = {
    logic: 'chain',
    textColor: '--ids__text',
    accentColor: '--ids__accent',
    backgroundColor: '--ids__background',
    surfaceAlpha: 0.7, // прозрачность поверхностей (рукав, плоскость)
    lineWidth: 9, // толщина чёрных линий, в единицах модели
    arrowWidth: 11, // толщина стрелок
    arrowHeads: true, // рисовать ли остриё; без него по пути идут отрезки
    speed: 1 // множитель скорости стрелок
  };

  const data = container.dataset;

  if (data.logic) {
    if (!LOGICS.includes(data.logic)) {
      throw new Error(`Unknown logic: ${data.logic}`);
    }
    config.logic = data.logic;
  }
  if (data.textColor) config.textColor = data.textColor;
  if (data.accentColor) config.accentColor = data.accentColor;
  if (data.backgroundColor) config.backgroundColor = data.backgroundColor;
  if (data.surfaceAlpha) config.surfaceAlpha = parseFloat(data.surfaceAlpha);
  if (data.lineWidth) config.lineWidth = parseFloat(data.lineWidth);
  if (data.arrowWidth) config.arrowWidth = parseFloat(data.arrowWidth);
  if (data.arrowHeads) config.arrowHeads = data.arrowHeads === 'true';
  if (data.speed) config.speed = parseFloat(data.speed);

  return config;
}
