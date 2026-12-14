// Instruments: what a sailor watches. Boat speed, heading, the true and apparent wind,
// sail trim (boom angle against the sheet, and the telltales at each luff), heel.

import type { HudState } from './sim/protocol';
import { KNOT } from './sim/constants';

const $ = (id: string) => document.getElementById(id)!;
const deg = (r: number) => (r * 180) / Math.PI;

export class Hud {
  private rose = ($('windrose') as HTMLCanvasElement).getContext('2d')!;
  private tells = ($('tells') as HTMLCanvasElement).getContext('2d')!;
  private msgTimer = 0;
  private lastMsg = '';
  private t = 0;
  private bannerTimer = 0;

  /** Full-width notice, e.g. on a camera change. */
  banner(text: string) {
    const b = $('banner');
    $('bannertext').textContent = text;
    b.classList.remove('show');
    void b.offsetWidth;
    b.classList.add('show');
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => b.classList.remove('show'), 1700);
  }

  update(h: HudState, ctl: { mainSheet: number; jibSheet: number; steer: number }, auto: boolean, dt: number) {
    this.t += dt;
    $('spd').textContent = (h.speed / KNOT).toFixed(1);
    $('sog').textContent = (h.sog / KNOT).toFixed(1);
    const hdgCompass = (((90 + deg(h.heading)) % 360) + 360) % 360; // 0 = north (-z), 90 = east (+x)
    $('hdg').textContent = String(Math.round(hdgCompass) % 360).padStart(3, '0');
    $('tws').textContent = (h.tws / KNOT).toFixed(1);
    $('aws').textContent = (h.aws / KNOT).toFixed(1);
    $('awa').textContent = `${Math.abs(deg(h.awa)).toFixed(0)}° ${h.awa >= 0 ? 'STBD' : 'PORT'}`;
    const twa = Math.atan2(Math.sin(h.twd - h.heading), Math.cos(h.twd - h.heading));
    $('twa').textContent = `${Math.abs(deg(twa)).toFixed(0)}°`;
    $('heel').textContent = `${Math.abs(deg(h.heel)).toFixed(0)}°`;
    $('sea').textContent = `${h.hs.toFixed(1)} m / ${h.tp.toFixed(1)} s`;
    $('lee').textContent = `${Math.abs(deg(h.leeway)).toFixed(0)}°`;
    ($('mainbar') as HTMLElement).style.width = `${Math.min(100, (deg(Math.abs(h.boomAngle)) / 85) * 100)}%`;
    ($('mainlim') as HTMLElement).style.left = `${Math.min(100, (deg(h.boomLimit) / 85) * 100)}%`;
    ($('jibbar') as HTMLElement).style.width = `${Math.min(100, ((ctl.jibSheet - 0.3) / 1.7) * 100)}%`;
    $('mainval').textContent = `${Math.abs(deg(h.boomAngle)).toFixed(0)}°`;
    $('jibval').textContent = `${ctl.jibSheet.toFixed(2)} m`;
    $('auto').style.display = auto ? 'block' : 'none';
    this.drawRose(h, twa);
    this.drawTells(h);
    // messages
    let msg = '';
    if (h.grounded > 0) msg = 'AGROUND';
    else if (Math.abs(h.awa) < 0.45 && h.speed < 0.6) msg = 'IN IRONS';
    else if (h.boomImpulse > 30) msg = 'GYBE!';
    if (msg && msg !== this.lastMsg) this.msgTimer = 2.5;
    this.lastMsg = msg || this.lastMsg;
    this.msgTimer -= dt;
    const m = $('msg');
    if (this.msgTimer > 0 || msg) {
      m.textContent = msg || this.lastMsg;
      m.style.opacity = '1';
    } else m.style.opacity = '0';
  }

  private drawRose(h: HudState, twa: number) {
    const g = this.rose, W = 150, c = W / 2;
    g.clearRect(0, 0, W, W);
    g.save();
    g.translate(c, c);
    // dial
    g.strokeStyle = 'rgba(160,220,235,0.45)';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(0, 0, 60, 0, Math.PI * 2);
    g.stroke();
    for (let a = 0; a < 360; a += 30) {
      const r = (a * Math.PI) / 180;
      g.beginPath();
      g.moveTo(Math.sin(r) * 55, -Math.cos(r) * 55);
      g.lineTo(Math.sin(r) * 60, -Math.cos(r) * 60);
      g.stroke();
    }
    // boat, bow up
    g.fillStyle = '#fff6ea';
    g.strokeStyle = '#0b2236';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -26);
    g.quadraticCurveTo(12, -6, 9, 22);
    g.lineTo(-9, 22);
    g.quadraticCurveTo(-12, -6, 0, -26);
    g.fill();
    g.stroke();
    // boom
    const b = h.boomAngle;
    g.strokeStyle = '#ff4f9a';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(Math.sin(b) * 22, -4 + Math.cos(b) * 22);
    g.stroke();
    // wind arrows: true (teal) and apparent (gold), pointing where the wind goes
    const arrow = (ang: number, col: string, len: number) => {
      // ang: direction the wind comes from, relative to bow, + = starboard
      const fx = Math.sin(ang), fy = -Math.cos(ang);
      const x0 = fx * 66, y0 = fy * 66, x1 = fx * (66 - len), y1 = fy * (66 - len);
      g.strokeStyle = col;
      g.fillStyle = col;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      g.stroke();
      const px = -fy, py = fx;
      g.beginPath();
      g.moveTo(x1 - fx * 0, y1);
      g.lineTo(x1 + fx * 9 + px * 5, y1 + fy * 9 + py * 5);
      g.lineTo(x1 + fx * 9 - px * 5, y1 + fy * 9 - py * 5);
      g.fill();
    };
    arrow(twa, '#19d3c5', 30);
    arrow(h.awa, '#ffb347', 24);
    g.restore();
  }

  private drawTells(h: HudState) {
    const g = this.tells, W = 200, H = 60;
    g.clearRect(0, 0, W, H);
    const one = (x: number, label: string, tell: number, luff: number) => {
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.font = 'bold 11px Trebuchet MS, sans-serif';
      g.fillText(label, x, 12);
      const flog = luff > 0.9;
      // windward streamer lifts when the sail is undertrimmed; leeward one stalls when over
      const ww = tell < 6 || flog ? 1 : 0;
      const lw = tell > 24 ? 1 : 0;
      const wob = (k: number) => Math.sin(this.t * 14 + k) * 4;
      const draw = (y: number, stalled: number, col: string, k: number) => {
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(x, y);
        if (stalled) {
          g.bezierCurveTo(x + 10, y - 8 + wob(k), x + 18, y + 8 - wob(k), x + 24, y - 6 + wob(k + 1));
        } else {
          g.lineTo(x + 34, y);
        }
        g.stroke();
      };
      draw(28, ww, ww ? '#ff4f9a' : '#19d3c5', 0);
      draw(46, lw, lw ? '#ff4f9a' : '#19d3c5', 2);
      g.fillStyle = 'rgba(255,255,255,0.75)';
      g.font = '10px Trebuchet MS, sans-serif';
      const verdict = flog ? 'LUFFING' : ww ? 'TRIM IN' : lw ? 'EASE' : 'DRAWING';
      g.fillText(verdict, x + 40, 40);
    };
    one(4, 'JIB', h.jibTell, h.jibLuff);
    one(104, 'MAIN', h.mainTell, h.mainLuff);
  }
}
