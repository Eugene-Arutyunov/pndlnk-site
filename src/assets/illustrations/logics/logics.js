/**
 * Иллюстрация logics: три логики артефакта — цепочка, мастерская, сеть.
 * Сюжет выбирается атрибутом data-logic у контейнера.
 */

import { AnimationLoop } from '../core/animation.js';
import { LogicsModel } from './logics-model.js';
import { LogicsRenderer } from './logics-renderer.js';
import { parseLogicsConfig } from './logics-config.js';

export class LogicsIllustration {
  constructor(container) {
    this.container = container;
    this.canvas = container.querySelector('.illustration-canvas');

    if (!this.canvas) {
      throw new Error('Canvas element not found in container');
    }

    this.config = parseLogicsConfig(container);
    this.model = new LogicsModel(this.config);
    this.renderer = new LogicsRenderer(this.canvas, container, this.config);
    this.animation = new AnimationLoop(() => this.onFrame());

    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resizeObserver = null;
    this.visibilityObserver = null;
  }

  onFrame() {
    this.renderer.render(this.model, performance.now() / 1000);
  }

  /** Один кадр без анимации: стрелка в середине пути */
  renderStill() {
    this.renderer.render(this.model, this.model.getStillTime());
  }

  start() {
    this.renderer.setupCanvas();

    this.resizeObserver = new ResizeObserver(() => {
      this.renderer.setupCanvas();
      if (this.reducedMotion) this.renderStill();
      else this.onFrame();
    });
    this.resizeObserver.observe(this.container);

    if (this.reducedMotion) {
      this.renderStill();
      return;
    }

    // Анимация идёт, только пока иллюстрация на экране: на странице их
    // бывает много
    this.visibilityObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) this.animation.start();
        else this.animation.stop();
      });
    });
    this.visibilityObserver.observe(this.container);
  }

  stop() {
    this.animation.stop();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.visibilityObserver) {
      this.visibilityObserver.disconnect();
      this.visibilityObserver = null;
    }
  }

  getModel() {
    return this.model;
  }

  getRenderer() {
    return this.renderer;
  }
}
