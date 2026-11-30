/**
 * Модель иллюстрации logics.
 *
 * Объекты неподвижны: вся геометрия (кольца рукава, силуэт поверхности,
 * плоскость, точки) считается один раз в конструкторе и хранится уже
 * спроецированной в 2D. Во времени меняется только положение стрелок.
 *
 * Стрелка — «окно» вдоль пути: остриё идёт от начала к концу, хвост отстаёт
 * на длину стрелки. У каждого отрезка пути есть слой: back рисуется до
 * полупрозрачной поверхности (стрелка внутри рукава или за плоскостью),
 * front — после неё.
 */

import { rotateX, rotateY, project3DTo2D } from '../core/geometry3d.js';

export const WIDTH = 1500;
export const HEIGHT = 1000;

const rad = deg => (deg * Math.PI) / 180;

/** Детерминированный генератор: раскладка точек одинакова при каждой загрузке */
function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class LogicsModel {
  constructor(config) {
    this.config = config;

    // Статичная геометрия, всё в 2D-координатах модели
    this.ringsBack = []; // отрезки задних половин колец
    this.ringsFront = []; // отрезки передних половин колец
    this.wallBack = []; // дальняя стенка рукава: грани, отвёрнутые от зрителя
    this.veil = []; // ближняя стенка рукава или плоскость сети — то, что перед стрелкой
    this.outline = []; // замкнутые чёрные контуры (плоскость сети)
    this.dots = []; // точки сети

    this.paths = []; // пути стрелок
    this.netArrows = [];
    this.nextSpawn = 0;

    if (config.logic === 'chain') this.buildChain();
    else if (config.logic === 'shop') this.buildShop();
    else this.buildNet();
  }

  /** Поворот камеры и проекция точки модели в 2D */
  project(point) {
    let p = rotateY(point, this.camera.y);
    p = rotateX(p, this.camera.x);
    return project3DTo2D(p, { centerX: WIDTH / 2, centerY: HEIGHT / 2 });
  }

  /* ---------- Рукав (цепочка и мастерская) ---------- */

  /**
   * Осевая линия рукава: плотная выборка точек в плоскости z = 0
   * с накопленной длиной и касательными
   */
  sampleCenterline(points) {
    const samples = points.map(p => ({ x: p.x, y: p.y, z: 0, s: 0 }));
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      b.s = a.s + Math.hypot(b.x - a.x, b.y - a.y);
    }
    samples.forEach((p, i) => {
      const a = samples[Math.max(0, i - 1)];
      const b = samples[Math.min(samples.length - 1, i + 1)];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      p.tx = (b.x - a.x) / len;
      p.ty = (b.y - a.y) / len;
    });
    return samples;
  }

  /** Точка осевой линии на длине s (линейная интерполяция) */
  centerlineAt(samples, s) {
    let i = 1;
    while (i < samples.length - 1 && samples[i].s < s) i++;
    const a = samples[i - 1];
    const b = samples[i];
    const k = b.s === a.s ? 0 : (s - a.s) / (b.s - a.s);
    const lerp = (u, v) => u + (v - u) * k;
    return { x: lerp(a.x, b.x), y: lerp(a.y, b.y), z: 0, tx: lerp(a.tx, b.tx), ty: lerp(a.ty, b.ty) };
  }

  /** Кольцо рукава: окружность в плоскости, перпендикулярной касательной */
  ringPoints(center, radius, count) {
    const points = [];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      // нормаль в плоскости осевой линии и бинормаль по оси z
      points.push({
        x: center.x - center.ty * Math.cos(a) * radius,
        y: center.y + center.tx * Math.cos(a) * radius,
        z: Math.sin(a) * radius
      });
    }
    return points;
  }

  /**
   * Собирает рукав: кольца (передние и задние половины), силуэт поверхности
   * и путь стрелки вдоль оси с выступами за оба конца
   */
  buildTube({ centerline, radius, ringCount, overhang }) {
    const samples = this.sampleCenterline(centerline);
    const total = samples[samples.length - 1].s;

    // Кольца: с равным шагом вдоль оси, включая оба торца
    for (let i = 0; i < ringCount; i++) {
      const center = this.centerlineAt(samples, (total * i) / (ringCount - 1));
      const centerZ = this.project(center).z;
      const ring = this.ringPoints(center, radius, 64).map(p => this.project(p));
      ring.forEach((a, j) => {
        const b = ring[(j + 1) % ring.length];
        // Меньший z — ближе к зрителю
        const target = (a.z + b.z) / 2 > centerZ ? this.ringsBack : this.ringsFront;
        target.push([a, b]);
      });
    }

    // Поверхность — сетка граней между соседними сечениями. Торцы открыты:
    // прозрачна именно стенка, в отверстие видно нутро рукава. Грани делятся
    // на дальнюю стенку (под стрелкой) и ближнюю (поверх стрелки); каждая
    // стенка заливается одним путём, поэтому швы между гранями не видны
    const step = 24;
    const around = 32;
    const sections = [];
    for (let i = 0, n = Math.ceil(total / step); i <= n; i++) {
      const center = this.centerlineAt(samples, (total * i) / n);
      sections.push({
        center: this.project(center),
        ring: this.ringPoints(center, radius, around).map(p => this.project(p))
      });
    }
    for (let i = 0; i < sections.length - 1; i++) {
      const a = sections[i];
      const b = sections[i + 1];
      for (let j = 0; j < around; j++) {
        const k = (j + 1) % around;
        const quad = [a.ring[j], a.ring[k], b.ring[k], b.ring[j]];
        // Наружная нормаль грани: от оси к середине грани; z < 0 — к зрителю
        const quadZ = (quad[0].z + quad[1].z + quad[2].z + quad[3].z) / 4;
        const axisZ = (a.center.z + b.center.z) / 2;
        (quadZ < axisZ ? this.veil : this.wallBack).push(this.orient(quad));
      }
    }

    // Путь стрелки: выступ до входа, ось, выступ после выхода.
    // Выступ, обращённый к зрителю, рисуется поверх поверхности
    const first = samples[0];
    const last = samples[samples.length - 1];
    const head = { x: first.x - first.tx * overhang, y: first.y - first.ty * overhang, z: 0 };
    const tail = { x: last.x + last.tx * overhang, y: last.y + last.ty * overhang, z: 0 };
    const headFront = this.project(head).z < this.project(first).z;
    const tailFront = this.project(tail).z < this.project(last).z;

    const path = [];
    path.push({ ...this.project(head), layer: headFront ? 'front' : 'back' });
    samples.forEach(p => path.push({ ...this.project(p), layer: 'back' }));
    path[path.length - 1].layer = tailFront ? 'front' : 'back';
    path.push({ ...this.project(tail), layer: 'back' });
    this.paths.push(this.measurePath(path));
  }

  /** Единый обход многоугольников: без него перекрытия в одном пути вычитаются */
  orient(polygon) {
    let area = 0;
    polygon.forEach((p, i) => {
      const q = polygon[(i + 1) % polygon.length];
      area += p.x * q.y - q.x * p.y;
    });
    return area < 0 ? polygon.slice().reverse() : polygon;
  }

  /** Накопленная длина пути в 2D: скорость стрелки ровная на экране */
  measurePath(points) {
    points[0].s = 0;
    for (let i = 1; i < points.length; i++) {
      points[i].s = points[i - 1].s + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return { points, total: points[points.length - 1].s };
  }

  buildChain() {
    // Смотрим слева и чуть снизу: окружности — узкие эллипсы, а ось
    // поднимается слева направо
    this.camera = { x: rad(14), y: rad(-50) };
    const half = 700;
    const centerline = [];
    for (let x = -half; x <= half; x += 20) centerline.push({ x, y: 0 });
    this.buildTube({ centerline, radius: 190, ringCount: 9, overhang: 300 });

    this.arrowLength = 250;
    this.arrowSpeed = 340;
    this.arrowGap = 420; // шаг между стрелками в потоке
  }

  buildShop() {
    this.camera = { x: rad(-24), y: rad(-30) };
    // Прямые участки короткие: сюжет горизонтальный
    const legX = 330;
    const top = -200;
    const arcY = -60;
    const centerline = [];
    for (let y = top; y < arcY; y += 20) centerline.push({ x: -legX, y });
    const arcSteps = 48;
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI * (1 - i / arcSteps);
      centerline.push({ x: Math.cos(a) * legX, y: arcY + Math.sin(a) * legX });
    }
    for (let y = arcY - 20; y >= top; y -= 20) centerline.push({ x: legX, y });
    this.buildTube({ centerline, radius: 125, ringCount: 11, overhang: 210 });

    this.arrowLength = 330;
    this.arrowSpeed = 520;
    this.arrowPause = 0.7; // секунд между проходами
  }

  /* ---------- Сеть ---------- */

  buildNet() {
    // Плоскость почти с торца: 10° от ребра, лёгкий наклон делает её
    // параллелограммом
    this.camera = { x: rad(-12), y: rad(80) };
    const side = 640;
    const half = side / 2;
    // Квадрат лежит в плоскости xy модели и после поворота встаёт ребром
    const corners = [
      { x: -half, y: -half, z: 0 },
      { x: half, y: -half, z: 0 },
      { x: half, y: half, z: 0 },
      { x: -half, y: half, z: 0 }
    ].map(p => this.project(p));
    this.veil.push(this.orient(corners));
    this.outline.push(corners);

    // Какая сторона экрана перед плоскостью: нормаль плоскости — ось z модели
    const normal = this.project({ x: 0, y: 0, z: 1 });
    const nx = normal.x - WIDTH / 2;
    const nz = normal.z;
    // Точка слева (x < центра) перед плоскостью, если нормаль с её стороны
    // смотрит на зрителя (z уменьшается)
    const leftIsFront = (nx < 0) === (nz < 0);

    // Точки: сетка со случайным сдвигом — хаотично, но равномерно
    const random = mulberry32(7);
    const columns = 3;
    const rows = 4;
    const sides = { left: [], right: [] };
    for (const [name, x0, x1] of [
      ['left', 40, 650],
      ['right', WIDTH - 650, WIDTH - 40]
    ]) {
      const cellW = (x1 - x0) / columns;
      const cellH = (HEIGHT - 80) / rows;
      for (let c = 0; c < columns; c++) {
        for (let r = 0; r < rows; r++) {
          const dot = {
            x: x0 + (c + 0.1 + random() * 0.8) * cellW,
            y: 40 + (r + 0.1 + random() * 0.8) * cellH
          };
          sides[name].push(dot);
          this.dots.push(dot);
        }
      }
    }
    this.netSides = sides;
    this.netLayers = { left: leftIsFront ? 'front' : 'back', right: leftIsFront ? 'back' : 'front' };
    // Плоскость в 2D: центр и две полуоси параллелограмма
    const center = this.project({ x: 0, y: 0, z: 0 });
    const axisU = this.project({ x: half, y: 0, z: 0 });
    const axisV = this.project({ x: 0, y: half, z: 0 });
    this.netPlane = {
      c: center,
      u: { x: axisU.x - center.x, y: axisU.y - center.y },
      v: { x: axisV.x - center.x, y: axisV.y - center.y }
    };

    this.arrowLength = 200;
    this.arrowSpeed = 430;
    this.spawnEvery = 0.55; // секунд между новыми стрелками
  }

  /**
   * Место прохода через плоскость. Путь стремится быть прямой a → b:
   * берём точку, где эта прямая пересекает случайную вертикаль квадрата.
   * Если прямая идёт мимо квадрата или слишком близко к его краю,
   * точка сдвигается внутрь — только тогда путь получает излом
   */
  netGate(a, b) {
    const { c, u, v } = this.netPlane;
    const margin = 0.7; // доля полустороны, дальше которой проход не пускаем
    const ku = (Math.random() * 2 - 1) * 0.6;
    const origin = { x: c.x + u.x * ku, y: c.y + u.y * ku };
    // a + t·(b − a) = origin + kv·v
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const det = dx * -v.y + v.x * dy;
    let kv = 0;
    if (Math.abs(det) > 1e-6) {
      const ox = origin.x - a.x;
      const oy = origin.y - a.y;
      kv = (dx * oy - dy * ox) / det;
    }
    kv = Math.max(-margin, Math.min(margin, kv));
    return { x: origin.x + v.x * kv, y: origin.y + v.y * kv };
  }

  spawnNetArrow(time) {
    const pick = list => list[Math.floor(Math.random() * list.length)];
    const fromLeft = Math.random() < 0.5;
    const from = fromLeft ? 'left' : 'right';
    const to = fromLeft ? 'right' : 'left';
    const a = pick(this.netSides[from]);
    const b = pick(this.netSides[to]);
    const gate = this.netGate(a, b);
    const path = this.measurePath([
      { x: a.x, y: a.y, layer: this.netLayers[from] },
      { x: gate.x, y: gate.y, layer: this.netLayers[to] },
      { x: b.x, y: b.y, layer: this.netLayers[to] }
    ]);
    this.netArrows.push({ path, born: time });
  }

  /* ---------- Стрелки ---------- */

  /**
   * Стрелки на момент времени time (секунды).
   * @returns {Array<{path, head: number, length: number}>} head — путь,
   *   пройденный остриём; может быть больше длины пути, пока втягивается древко
   */
  getArrows(time) {
    const speed = this.arrowSpeed * this.config.speed;
    const length = this.arrowLength;

    if (this.config.logic === 'net') {
      if (time >= this.nextSpawn) {
        this.spawnNetArrow(time);
        this.nextSpawn = time + this.spawnEvery / this.config.speed;
      }
      this.netArrows = this.netArrows.filter(a => (time - a.born) * speed < a.path.total + length);
      return this.netArrows.map(a => ({ path: a.path, head: (time - a.born) * speed, length }));
    }

    const path = this.paths[0];
    const life = path.total + length; // путь острия от рождения до исчезновения

    if (this.config.logic === 'chain') {
      // Непрерывный поток: стрелки идут с равным шагом
      const count = Math.ceil(life / this.arrowGap);
      const cycle = count * this.arrowGap;
      const arrows = [];
      for (let k = 0; k < count; k++) {
        const head = (time * speed + k * this.arrowGap) % cycle;
        if (head < life) arrows.push({ path, head, length });
      }
      return arrows;
    }

    // Мастерская: строго одна стрелка, между проходами пауза
    const cycle = life + this.arrowPause * speed;
    const head = (time * speed) % cycle;
    return head < life ? [{ path, head, length }] : [];
  }

  /** Момент для статичного кадра (prefers-reduced-motion) */
  getStillTime() {
    if (this.config.logic === 'net') return 0;
    const path = this.paths[0];
    return (path.total / 2 + this.arrowLength / 2) / (this.arrowSpeed * this.config.speed);
  }
}
