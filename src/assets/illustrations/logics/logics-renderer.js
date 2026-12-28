/**
 * Рендерер иллюстрации logics.
 * В отличие от BaseRenderer канвас не квадратный, а по размеру контейнера;
 * рисуем прямо в координатах модели 1500×1000 через трансформацию контекста.
 */

import { BaseRenderer } from '../core/renderer.js';
import { WIDTH, HEIGHT } from './logics-model.js';

export class LogicsRenderer extends BaseRenderer {
  constructor(canvas, container, config) {
    super(canvas, container);
    this.config = config;
    this.width = 0;
    this.height = 0;
    this.scale = 1;
  }

  setupCanvas() {
    const rect = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;

    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';
    this.ctx = this.canvas.getContext('2d');

    // Модель вписывается в контейнер целиком и встаёт по центру
    this.scale = Math.min(rect.width / WIDTH, rect.height / HEIGHT);
    this.offsetX = (rect.width - WIDTH * this.scale) / 2;
    this.offsetY = (rect.height - HEIGHT * this.scale) / 2;
  }

  clear() {
    if (!this.ctx) return;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(model, time) {
    if (!this.ctx || !this.width) return;
    const ctx = this.ctx;
    const k = this.scale * this.dpr;

    this.clear();
    ctx.setTransform(k, 0, 0, k, this.offsetX * this.dpr, this.offsetY * this.dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const ink = this.getColorFromCSS(this.config.textColor, 1) || 'rgb(0, 0, 0)';
    const accent = this.getColorFromCSS(this.config.accentColor, 1) || 'rgb(255, 105, 105)';
    const surface =
      this.getColorFromCSS(this.config.backgroundColor, this.config.surfaceAlpha) ||
      `rgba(255, 255, 255, ${this.config.surfaceAlpha})`;

    const { arrows, ripples } = model.getState(time);
    const drawRipples = layer =>
      ripples.filter(r => r.layer === layer).forEach(r => this.drawRipple(r, model, accent));

    // От дальнего к ближнему: дальняя стенка рукава, задние половины колец,
    // стрелки внутри, ближняя стенка, затем всё, что перед ней
    this.drawDots(model.dots.filter(d => d.layer !== 'front'), accent);
    this.fillPolygons(model.wallBack, surface);
    this.strokeSegments(model.ringsBack, ink, this.config.lineWidth);
    arrows.forEach(arrow => this.drawArrow(arrow, 'back', accent));
    drawRipples('back');

    this.fillPolygons(model.veil, surface);
    drawRipples('surface');
    this.strokePolygons(model.outline, ink, this.config.lineWidth);

    this.strokeSegments(model.ringsFront, ink, this.config.lineWidth);
    arrows.forEach(arrow => this.drawArrow(arrow, 'front', accent));
    drawRipples('front');

    this.drawDots(model.dots.filter(d => d.layer === 'front'), accent);
  }

  strokeSegments(segments, color, width) {
    if (!segments.length) return;
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    segments.forEach(([a, b]) => {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    });
    ctx.stroke();
  }

  /** Все многоугольники — одним путём: перекрытия не складывают прозрачность */
  fillPolygons(polygons, color) {
    if (!polygons.length) return;
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    polygons.forEach(polygon => {
      polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    });
    ctx.fill('nonzero');
  }

  strokePolygons(polygons, color, width) {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    polygons.forEach(polygon => {
      ctx.beginPath();
      polygon.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
    });
  }

  drawDots(dots, color) {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    dots.forEach(dot => {
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, this.config.arrowWidth * 1.3, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  /**
   * «Круг на воде»: окружность расходится в своей плоскости и гаснет.
   * В проекции окружность — эллипс с полуосями e1, e2
   */
  drawRipple(ripple, model, color) {
    const ctx = this.ctx;
    const t = ripple.age;
    const radius = model.rippleRadius * (1 - (1 - t) * (1 - t)); // быстро в начале, затухая
    ctx.save();
    if (model.clip) {
      ctx.beginPath();
      model.clip.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.clip();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = this.config.arrowWidth * 0.6;
    ctx.globalAlpha = 1 - t;
    ctx.beginPath();
    for (let j = 0; j <= 48; j++) {
      const a = (j / 48) * Math.PI * 2;
      const x = ripple.x + (ripple.e1.x * Math.cos(a) + ripple.e2.x * Math.sin(a)) * radius;
      const y = ripple.y + (ripple.e1.y * Math.cos(a) + ripple.e2.y * Math.sin(a)) * radius;
      if (j) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Точка пути на длине s и индекс отрезка, на котором она лежит */
  pointAt(path, s) {
    const points = path.points;
    let i = 1;
    while (i < points.length - 1 && points[i].s < s) i++;
    const a = points[i - 1];
    const b = points[i];
    const t = b.s === a.s ? 0 : Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, index: i - 1 };
  }

  /**
   * Часть стрелки, лежащая в слое layer.
   * Древко — отрезок пути от хвоста до острия; остриё вырастает вместе
   * со стрелкой в начале и схлопывается первым в конце
   */
  drawArrow(arrow, layer, color) {
    const { path, head, length } = arrow;
    const ctx = this.ctx;
    const points = path.points;
    const tipS = Math.min(head, path.total);
    const tailS = Math.max(0, head - length);
    if (tipS <= tailS) return;

    const tail = this.pointAt(path, tailS);
    const tip = this.pointAt(path, tipS);

    ctx.strokeStyle = color;
    ctx.lineWidth = this.config.arrowWidth;

    // Древко: проходим отрезки пути между хвостом и остриём
    ctx.beginPath();
    for (let i = tail.index; i <= tip.index; i++) {
      if (points[i].layer !== layer) continue;
      const a = i === tail.index ? tail : points[i];
      const b = i === tip.index ? tip : points[i + 1];
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Остриё: в слое того отрезка, где оно сейчас
    if (!this.config.arrowHeads) return;
    if (points[tip.index].layer !== layer) return;
    const size = this.config.arrowWidth * 5;
    const grow = Math.min(1, head / size); // вырастает из точки
    const fade = Math.min(1, Math.max(0, 1 - (head - path.total) / size)); // пропадает первым
    const headSize = size * Math.min(grow, fade);
    if (headSize < 1) return;

    const before = this.pointAt(path, Math.max(0, tipS - 12));
    const angle = Math.atan2(tip.y - before.y, tip.x - before.x);
    const spread = Math.PI / 5.5;
    ctx.beginPath();
    ctx.moveTo(tip.x - Math.cos(angle - spread) * headSize, tip.y - Math.sin(angle - spread) * headSize);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(tip.x - Math.cos(angle + spread) * headSize, tip.y - Math.sin(angle + spread) * headSize);
    ctx.stroke();
  }
}
