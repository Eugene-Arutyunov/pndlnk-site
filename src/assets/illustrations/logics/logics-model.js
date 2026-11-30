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

    this.zoom = 1; // общий масштаб сюжета
    this.perspective = 0; // расстояние до камеры; 0 — ортогональная проекция
    this.pan = { x: 0, y: 0 }; // сдвиг сюжета в кадре
    this.paths = []; // пути стрелок вдоль оси рукава
    this.rippleDuration = 0.85; // секунд живёт «круг на воде»
    this.rippleRadius = 132;
    this.clip = null; // многоугольник, которым обрезаются круги (плоскость сети)
    this.netArrows = [];
    this.nextSpawn = 0;

    if (config.logic === 'chain') this.buildChain();
    else if (config.logic === 'shop') this.buildShop();
    else this.buildNet();
  }

  /** Поворот камеры и проекция точки модели в 2D */
  project(point) {
    const scaled = { x: point.x * this.zoom, y: point.y * this.zoom, z: point.z * this.zoom };
    let p = rotateY(scaled, this.camera.y);
    p = rotateX(p, this.camera.x);
    if (this.perspective) {
      // Чем дальше точка (больше z), тем она мельче и ближе к центру
      const k = this.perspective / (this.perspective + p.z);
      p = { x: p.x * k, y: p.y * k, z: p.z };
    }
    return project3DTo2D(p, { centerX: WIDTH / 2 + this.pan.x, centerY: HEIGHT / 2 + this.pan.y });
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
   * и путь стрелки вдоль оси с выступами за оба конца: overhangIn — до входа,
   * overhangOut — после выхода (по умолчанию — шаг колец: стрелка исчезает
   * там, где стояло бы следующее кольцо)
   */
  buildTube({ centerline, radius, ringCount, overhangIn, overhangOut }) {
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
    const out = overhangOut ?? total / (ringCount - 1);
    const first = samples[0];
    const last = samples[samples.length - 1];
    const head = { x: first.x - first.tx * overhangIn, y: first.y - first.ty * overhangIn, z: 0 };
    const tail = { x: last.x + last.tx * out, y: last.y + last.ty * out, z: 0 };
    const headFront = this.project(head).z < this.project(first).z;
    const tailFront = this.project(tail).z < this.project(last).z;

    const points = [];
    points.push({ ...this.project(head), layer: headFront ? 'front' : 'back' });
    samples.forEach(p => points.push({ ...this.project(p), layer: 'back' }));
    points[points.length - 1].layer = tailFront ? 'front' : 'back';
    points.push({ ...this.project(tail), layer: tailFront ? 'front' : 'back' });
    const path = this.measurePath(points);

    // Плоскость поперёк пути в точке, где стрелка исчезает: на ней расходится
    // круг. e1, e2 — проекции единичных векторов этой плоскости; ими же
    // стрелка смещается от оси
    const end = points[points.length - 1];
    const unitN = this.project({ x: tail.x - last.ty, y: tail.y + last.tx, z: 0 });
    const unitB = this.project({ x: tail.x, y: tail.y, z: 1 });
    path.plane = {
      e1: { x: (unitN.x - end.x) / this.zoom, y: (unitN.y - end.y) / this.zoom },
      e2: { x: (unitB.x - end.x) / this.zoom, y: (unitB.y - end.y) / this.zoom }
    };
    path.rippleLayer = tailFront ? 'front' : 'back';
    this.paths.push(path);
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
    // Смотрим справа и чуть сверху, с настоящей перспективой: дальние кольца
    // мельче, ближние крупнее; ось поднимается слева направо, стрелки летят
    // на зрителя
    this.camera = { x: rad(-14), y: rad(50) };
    this.perspective = 9000;
    // Дальний конец длиннее ближнего: в перспективе он сжимается,
    // и рукав встаёт по центру кадра
    const from = -800;
    const to = 640;
    const radius = 170;
    const overhangIn = 420; // стрелки рождаются поодаль от рукава, на виду
    const overhangOut = 150;
    const centerline = [];
    for (let x = from; x <= to; x += 20) centerline.push({ x, y: 0 });
    this.buildTube({ centerline, radius, ringCount: 9, overhangIn, overhangOut });

    // Опорные точки пути стрелки вдоль оси x: до входа, сам рукав, после выхода
    const xs = [from - overhangIn];
    for (let i = 0; i <= 12; i++) xs.push(from + ((to - from) * i) / 12);
    xs.push(to + overhangOut);
    this.chainXs = xs;
    this.chainPaths = new Map(); // пути стрелок по номеру стрелки

    this.arrowLength = 330;
    this.arrowSpeed = 1000; // вдоль оси, в единицах модели
    this.arrowGap = 400; // средний шаг между стрелками в потоке
    this.arrowJitter = 0.7; // разброс момента появления, в долях шага
    this.arrowSpread = radius * 0.62; // дальше от оси стрелки не летят: не у стенок
    this.rippleRadius = 110;
  }

  /**
   * Путь стрелки цепочки: прямая, параллельная оси, со сдвигом (dy, dz).
   * Длина пути меряется в 3D — на экране стрелка разгоняется и растёт,
   * приближаясь к зрителю
   */
  chainPath(dy, dz) {
    const xs = this.chainXs;
    const last = xs.length - 1;
    const points = xs.map((x, i) => ({
      ...this.project({ x, y: dy, z: dz }),
      s: x - xs[0],
      // Выступ за ближним торцом — перед стенкой рукава
      layer: i >= last - 1 ? 'front' : 'back'
    }));
    const end = points[last];
    const unitN = this.project({ x: xs[last], y: dy + 1, z: dz });
    const unitB = this.project({ x: xs[last], y: dy, z: dz + 1 });
    return {
      points,
      total: end.s,
      plane: {
        e1: { x: unitN.x - end.x, y: unitN.y - end.y },
        e2: { x: unitB.x - end.x, y: unitB.y - end.y }
      }
    };
  }

  buildShop() {
    this.camera = { x: rad(-24), y: rad(-30) };
    this.zoom = 1.1;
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
    this.buildTube({ centerline, radius: 125, ringCount: 11, overhangIn: 210 });
    this.rippleRadius = 137 * this.zoom; // круг — чуть шире следующего кольца рукава

    this.arrowLength = 330;
    this.arrowSpeed = 660;
    this.arrowPause = 0.7; // секунд между проходами
  }

  /* ---------- Сеть ---------- */

  buildNet() {
    // Диск развёрнут на 20° от ребра, с лёгким наклоном; вместе с ним
    // повёрнута вся сцена с точками
    this.camera = { x: rad(-12), y: rad(70) };
    this.pan = { x: 0, y: -22 }; // наклон уводит дальнюю группу точек вниз
    // Диск лежит в плоскости xy модели, его нормаль — ось z
    const half = 390;
    const disc = [];
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      disc.push(this.project({ x: Math.cos(a) * half, y: Math.sin(a) * half, z: 0 }));
    }
    this.veil.push(this.orient(disc));
    this.outline.push(disc);
    this.clip = disc; // круг на воде не выходит за диск

    // Сторона диска, обращённая к зрителю: та, куда смотрит нормаль,
    // если после поворота её z уменьшается
    const positiveIsFront = this.project({ x: 0, y: 0, z: 1 }).z < 0;
    this.netLayers = {
      positive: positiveIsFront ? 'front' : 'back',
      negative: positiveIsFront ? 'back' : 'front'
    };

    // Точки сидят на двух невидимых плоскостях, параллельных диску, и вписаны
    // в такие же круги: раскладка по спирали даёт равномерность, сдвиги
    // в плоскости и поперёк неё — хаос. В проекции каждая группа читается
    // эллипсом — повёрнутым диском
    const random = mulberry32(7);
    const perSide = 28;
    const distance = 500; // от диска до плоскости точек
    const spread = 400; // радиус круга точек
    const golden = Math.PI * (3 - Math.sqrt(5));
    const sides = { positive: [], negative: [] };
    for (const name of ['positive', 'negative']) {
      const sign = name === 'positive' ? 1 : -1;
      const turn = random() * Math.PI * 2;
      for (let i = 0; i < perSide; i++) {
        const r = spread * Math.sqrt((i + 0.6) / perSide);
        const a = turn + i * golden;
        const dot = this.project({
          x: Math.cos(a) * r + (random() - 0.5) * 280,
          y: Math.sin(a) * r + (random() - 0.5) * 280,
          z: sign * distance + (random() - 0.5) * 520
        });
        // Облако рыхлое: крайние точки держим в кадре
        dot.x = Math.max(30, Math.min(WIDTH - 30, dot.x));
        dot.y = Math.max(30, Math.min(HEIGHT - 30, dot.y));
        dot.layer = this.netLayers[name];
        sides[name].push(dot);
        this.dots.push(dot);
      }
    }
    this.netSides = sides;

    // Плоскость диска в 2D: центр и две полуоси
    const center = this.project({ x: 0, y: 0, z: 0 });
    const axisU = this.project({ x: half, y: 0, z: 0 });
    const axisV = this.project({ x: 0, y: half, z: 0 });
    this.netRadius = half;
    this.netPlane = {
      c: center,
      u: { x: axisU.x - center.x, y: axisU.y - center.y },
      v: { x: axisV.x - center.x, y: axisV.y - center.y }
    };

    this.rippleRadius = 220;
    this.arrowLength = 200;
    this.arrowSpeed = 900;
    this.spawnEvery = 0.35; // секунд между новыми стрелками
  }

  /**
   * Место прохода через диск. Путь стремится быть прямой a → b:
   * берём точку, где эта прямая пересекает случайную вертикаль диска.
   * Если прямая идёт мимо диска или слишком близко к его краю,
   * точка сдвигается внутрь — только тогда путь получает излом
   */
  netGate(a, b) {
    const { c, u, v } = this.netPlane;
    const margin = 0.7; // доля радиуса, дальше которой проход не пускаем
    const ku = (Math.random() * 2 - 1) * 0.5;
    const limit = Math.sqrt(margin * margin - ku * ku);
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
    kv = Math.max(-limit, Math.min(limit, kv));
    return { x: origin.x + v.x * kv, y: origin.y + v.y * kv };
  }

  spawnNetArrow(time) {
    const pick = list => list[Math.floor(Math.random() * list.length)];
    const forward = Math.random() < 0.5;
    const from = forward ? 'positive' : 'negative';
    const to = forward ? 'negative' : 'positive';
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

  /* ---------- Стрелки и круги ---------- */

  /**
   * Состояние на момент времени time (секунды).
   * arrows: {path, head, length} — head — путь, пройденный остриём; может
   *   быть больше длины пути, пока втягивается древко.
   * ripples: {x, y, e1, e2, age, layer} — «круги на воде»: центр, две полуоси
   *   единичной окружности в плоскости кругов и возраст в долях (0…1)
   */
  getState(time) {
    const speed = this.arrowSpeed * this.config.speed;
    const length = this.arrowLength;
    const rippleSpan = this.rippleDuration * speed; // путь острия за жизнь кругов
    const arrows = [];
    const ripples = [];

    if (this.config.logic === 'net') {
      if (time >= this.nextSpawn) {
        this.spawnNetArrow(time);
        this.nextSpawn = time + this.spawnEvery / this.config.speed;
      }
      const { u, v } = this.netPlane;
      const scale = 1 / this.netRadius;
      const e1 = { x: u.x * scale, y: u.y * scale };
      const e2 = { x: v.x * scale, y: v.y * scale };
      this.netArrows = this.netArrows.filter(a => {
        const head = (time - a.born) * speed;
        return head < Math.max(a.path.total + length, a.path.points[1].s + rippleSpan);
      });
      this.netArrows.forEach(a => {
        const head = (time - a.born) * speed;
        if (head < a.path.total + length) arrows.push({ path: a.path, head, length });
        // Круги — там и тогда, где остриё прошло через диск
        const gate = a.path.points[1];
        const passed = head - gate.s;
        if (passed > 0 && passed < rippleSpan) {
          ripples.push({ x: gate.x, y: gate.y, e1, e2, age: passed / rippleSpan, layer: 'surface' });
        }
      });
      return { arrows, ripples };
    }

    const path = this.paths[0];
    const life = path.total + length; // путь острия от рождения до исчезновения
    const span = path.total + Math.max(length, rippleSpan);
    const end = path.points[path.points.length - 1];
    const { e1, e2 } = path.plane;

    if (this.config.logic === 'chain') {
      // Непрерывный поток. У каждой стрелки свой номер; по нему
      // детерминированно выбираются момент появления и место в сечении
      // рукава — случайное, но не у стенок
      const gap = this.arrowGap;
      const axis = this.chainXs[this.chainXs.length - 1] - this.chainXs[0];
      const chainLife = axis + length;
      const chainSpan = axis + Math.max(length, rippleSpan);
      const travelled = time * speed;
      const alive = new Set();
      for (let j = Math.floor((travelled - chainSpan) / gap) - 1; j <= Math.ceil(travelled / gap); j++) {
        const random = mulberry32(j * 7919 + 13);
        const head = travelled - (j + random() * this.arrowJitter) * gap;
        if (head <= 0 || head >= chainSpan) continue;
        alive.add(j);
        if (!this.chainPaths.has(j)) {
          const angle = random() * Math.PI * 2;
          const distance = Math.sqrt(random()) * this.arrowSpread;
          this.chainPaths.set(j, this.chainPath(Math.cos(angle) * distance, Math.sin(angle) * distance));
        }
        const lane = this.chainPaths.get(j);
        if (head < chainLife) arrows.push({ path: lane, head, length });
        const passed = head - lane.total;
        if (passed > 0 && passed < rippleSpan) {
          const tip = lane.points[lane.points.length - 1];
          ripples.push({ x: tip.x, y: tip.y, ...lane.plane, age: passed / rippleSpan, layer: 'front' });
        }
      }
      for (const j of this.chainPaths.keys()) if (!alive.has(j)) this.chainPaths.delete(j);
      return { arrows, ripples };
    }

    // Мастерская: строго одна стрелка, между проходами пауза
    const cycle = span + this.arrowPause * speed;
    const head = (time * speed) % cycle;
    if (head < life) arrows.push({ path, head, length });
    const passed = head - path.total;
    if (passed > 0 && passed < rippleSpan) {
      ripples.push({ x: end.x, y: end.y, e1, e2, age: passed / rippleSpan, layer: path.rippleLayer });
    }
    return { arrows, ripples };
  }

  /** Момент для статичного кадра (prefers-reduced-motion) */
  getStillTime() {
    if (this.config.logic === 'net') return 0;
    const path = this.paths[0];
    return (path.total / 2 + this.arrowLength / 2) / (this.arrowSpeed * this.config.speed);
  }
}
