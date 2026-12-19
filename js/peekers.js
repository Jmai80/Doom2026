// Fiender: spawnar nära spelaren, glider i sidled som skjutbanedockor,
// och elimineras med skott. Banans boss (boss: true) kan skjuta tillbaka —
// en träff stjäl tid från spelaren.
//
// State-maskin per fiende: 'waiting' → 'active' → 'dying' → 'gone'

import { player }                       from './player.js';
import { isWall }                       from './map.js';
import { state, stealTime }             from './state.js';
import { LEVELS }                       from './levels.js';
import { VIEW_W, VIEW_H, COL_W,
         NUM_RAYS, FOV, HALF_FOV }      from './constants.js';

const FADE_IN    = 0.4;    // s: fade-in vid spawn
const DEATH_TIME = 0.5;    // s: fallanimation innan 'gone'
const BOSS_AIM   = 0.7;    // s: bossens telegrafering innan skottet
const BOSS_COOLDOWN = 2.6; // s: mellan bosskott
const BOSS_DAMAGE   = 3;   // sekunder som stjäls per träff

export let peekers = [];

/** Skapar färska fiendeobjekt från banans definitioner. Anropas av loadLevel(). */
export function loadEnemies(defs, swayFactor = 1) {
  peekers = defs.map((d, i) => ({
    x: d.x, y: d.y,
    anchorX: d.x, anchorY: d.y,        // mittpunkt för sidledsglidet
    triggerDist: d.triggerDist,
    boss: !!d.boss,
    // Valfria per-boss-värden från bandatan (faller tillbaka på konstanterna)
    aimTime:      d.aimTime,
    cooldownTime: d.cooldownTime,
    damage:       d.damage,
    state: 'waiting',
    fadeTimer: 0,
    deathTimer: 0,
    // Sidledsrörelse: fas och hastighet varieras per fiende så de inte
    // rör sig i takt. Axeln (x eller y) avgörs vid spawn utifrån fritt utrymme.
    swayT: i * 1.7,
    swaySpeed: (1.2 + (i % 3) * 0.35) * swayFactor,
    swayAxis: null,
    swayAmp: 0,        // sätts av pickSwayAxis vid aktivering
    // Boss-fält
    aimTimer: 0,
    fireCooldown: 1.5,                 // liten frist innan första skottet
  }));
}

/** Uppdaterar alla fiender. scene behövs för bossens skottljud. */
export function updatePeekers(dt, scene) {
  peekers.forEach(p => {
    if (p.state === 'gone') return;

    const dist = Math.hypot(p.x - player.x, p.y - player.y);

    if (p.state === 'waiting') {
      if (p.boss) {
        // Bossen spawnar OMEDELBART när sista vanliga fienden skjutits —
        // inget närhetskrav, så spelaren slipper leta för att trigga den.
        // Minimappens stora markör visar var den väntar.
        const othersDown = peekers.every(
          q => q.boss || q.state === 'dying' || q.state === 'gone'
        );
        if (othersDown) {
          p.state     = 'active';
          p.fadeTimer = 0;
          p.swayAxis  = pickSwayAxis(p);
        }
      } else if (dist < p.triggerDist) {
        p.state     = 'active';
        p.fadeTimer = 0;
        p.swayAxis  = pickSwayAxis(p);
      }

    } else if (p.state === 'active') {
      p.fadeTimer = Math.min(p.fadeTimer + dt, FADE_IN);
      updateSway(p, dt);
      if (p.boss) updateBoss(p, dt, dist, scene);

    } else if (p.state === 'dying') {
      p.deathTimer -= dt;
      if (p.deathTimer <= 0) p.state = 'gone';
    }
  });
}

/**
 * Sticky aim-stöd: true om siktet ligger nära en aktiv fiende.
 * main.js sänker vridkänsligheten på touch-enheter när detta är sant,
 * så att siktet "fastnar" lite på målet i stället för att svepa förbi.
 */
export function nearAimTarget() {
  for (const p of peekers) {
    if (p.state !== 'active') continue;
    const dx = p.x - player.x;
    const dy = p.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.1 || dist > 14) continue;
    let a = Math.atan2(dy, dx) - player.dir;
    while (a >  Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    // Något bredare zon än träffzonen — inbromsningen ska börja strax innan
    if (Math.abs(a) < Math.atan(0.45 / dist)) return true;
  }
  return false;
}

/** Skjuten fiende: starta dödsanimationen. Anropas av weapon.js. */
export function killPeeker(p) {
  p.state      = 'dying';
  p.deathTimer = DEATH_TIME;
}

// ---------------------------------------------------------------------------
//  Sidledsrörelse — skjutbanedockor
// ---------------------------------------------------------------------------

// Adaptiv glidamplitud: prova fallande amplituder och returnera den största
// som får plats längs axeln (0 = inget utrymme alls).
function axisAmp(p, axis) {
  const m = 0.15;   // marginal utöver amplituden
  for (const a of [0.5, 0.4, 0.3, 0.2]) {
    const r = a + m;
    const free = axis === 'x'
      ? !isWall(p.anchorX - r, p.anchorY) && !isWall(p.anchorX + r, p.anchorY)
      : !isWall(p.anchorX, p.anchorY - r) && !isWall(p.anchorX, p.anchorY + r);
    if (free) return a;
  }
  return 0;
}

// Välj den axel som ger störst glidutrymme. Sätter även p.swayAmp.
// Bara fiender helt inklämda åt alla håll blir stillastående.
function pickSwayAxis(p) {
  const ax = axisAmp(p, 'x');
  const ay = axisAmp(p, 'y');
  if (ax === 0 && ay === 0) { p.swayAmp = 0; return null; }
  if (ax >= ay) { p.swayAmp = ax; return 'x'; }
  p.swayAmp = ay;
  return 'y';
}

function updateSway(p, dt) {
  if (!p.swayAxis) return;
  // Bossen står stilla medan den siktar — tydlig telegraf
  if (p.boss && p.aimTimer > 0) return;

  p.swayT += dt * p.swaySpeed;
  const offset = Math.sin(p.swayT) * p.swayAmp;
  const nx = p.swayAxis === 'x' ? p.anchorX + offset : p.anchorX;
  const ny = p.swayAxis === 'y' ? p.anchorY + offset : p.anchorY;
  // Säkerhetskoll — rör dig bara om målcellen är öppen
  if (!isWall(nx, ny)) { p.x = nx; p.y = ny; }
}

// ---------------------------------------------------------------------------
//  Boss — siktar (telegraferar) och skjuter om fri siktlinje finns
// ---------------------------------------------------------------------------

function updateBoss(p, dt, dist, scene) {
  p.fireCooldown = Math.max(0, p.fireCooldown - dt);

  if (p.aimTimer > 0) {
    // Telegrafering pågår — avfyra när den löper ut
    p.aimTimer -= dt;
    if (p.aimTimer <= 0) {
      p.fireCooldown = p.cooldownTime ?? BOSS_COOLDOWN;
      // Träff bara om spelaren fortfarande är i fri siktlinje —
      // att bryta siktlinjen bakom en vägg är spelarens försvar.
      if (hasLineOfSight(p)) {
        stealTime(p.damage ?? BOSS_DAMAGE);
        scene?.sound.play('shoot', { volume: 0.45, rate: 0.55 });   // mörkare ton
      }
    }
  } else if (p.fireCooldown === 0 && dist < p.triggerDist + 2 && hasLineOfSight(p)) {
    p.aimTimer = p.aimTime ?? BOSS_AIM;   // börja sikta — glöden pulserar rött (se render)
  }
}

// Enkel siktlinjekoll: stega längs linjen fiende→spelare i små steg.
function hasLineOfSight(p) {
  const dx = player.x - p.x;
  const dy = player.y - p.y;
  const dist = Math.hypot(dx, dy);
  const steps = Math.ceil(dist / 0.1);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (isWall(p.x + dx * t, p.y + dy * t)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
//  Rendering
// ---------------------------------------------------------------------------

export function renderPeekers(gfx, zBuffer) {
  peekers.forEach(p => {
    if (p.state !== 'active' && p.state !== 'dying') return;

    const dx = p.x - player.x;
    const dy = p.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.1) return;

    let angleDiff = Math.atan2(dy, dx) - player.dir;
    while (angleDiff >  Math.PI) angleDiff -= Math.PI * 2;
    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
    if (Math.abs(angleDiff) > HALF_FOV + 0.2) return;

    const perpDist = dist * Math.cos(angleDiff);
    if (perpDist <= 0) return;

    const screenX = Math.round((angleDiff / FOV + 0.5) * VIEW_W);
    let spriteH = Math.min(VIEW_H / perpDist, VIEW_H * 3);
    if (p.boss) spriteH *= 1.35;   // bossen är klart större

    const halfW = spriteH * 0.28;
    const c0 = Math.max(0, Math.round((screenX - halfW) / COL_W));
    const c1 = Math.min(NUM_RAYS - 1, Math.round((screenX + halfW) / COL_W));
    let visible = false;
    for (let c = c0; c <= c1; c++) {
      if (zBuffer[c] >= perpDist) { visible = true; break; }
    }
    if (!visible) return;

    let alpha = p.fadeTimer / FADE_IN;
    let fallT = 0;   // 0 = stående, 1 = omkullfallen
    if (p.state === 'dying') {
      fallT = 1 - p.deathTimer / DEATH_TIME;
      alpha = 1 - fallT * 0.6;   // tonar samtidigt bort något
    }

    drawEnemy(gfx, screenX, VIEW_H / 2, spriteH, alpha, p, fallT, perpDist);
  });
}

// ---------------------------------------------------------------------------
//  Fiendens utseende — platta, skuggade former i samma stil som väggarna
// ---------------------------------------------------------------------------
//
// Vanlig fiende: en gråbent vätte i sliten rock. Boss: en röd demon med horn.
// Ljuset kommer från vänster: vänster sida och vänstra lemmar får den ljusa
// tonen, höger sida den mörka (samma knep som väggarnas side0/side1).
// Kroppen mörknar i banans dimma precis som väggarna, men ögonen lyser alltid.

const LOOK = {
  vanlig: {
    hud:   [0xb9b49a, 0x878266],   // ljus, mörk
    rock:  [0x5a4636, 0x3d2f25],
    byxor: [0x3a3a40, 0x26262b],
    ogon:  0xffd23a,
    glod:  0xff8844,
    axel:  0.13, midja: 0.085,
  },
  boss: {
    hud:   [0xd6452f, 0x9a2c1c],
    rock:  [0x6a1a14, 0x4a110d],
    byxor: [0x2b1512, 0x1c0d0b],
    ogon:  0xfff07a,
    glod:  0xff2020,
    axel:  0.17, midja: 0.10,
  },
};

// Avståndsdimma som för väggarna, men aldrig helt svart så fienden syns.
function dimma(color, dist) {
  const lv  = LEVELS[state.currentLevel] ?? {};
  const fog = Math.max(0.35, 1 - dist / (lv.fogDist ?? 10));
  const r = Math.round(((color >> 16) & 0xff) * fog);
  const g = Math.round(((color >> 8)  & 0xff) * fog);
  const b = Math.round(( color        & 0xff) * fog);
  return (r << 16) | (g << 8) | b;
}

// En lem som en tjock fylld stav med runda leder.
function lem(gfx, x1, y1, x2, y2, w, color, alpha) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len * w / 2, ny = dx / len * w / 2;
  gfx.fillStyle(color, alpha);
  gfx.fillPoints([
    { x: x1 + nx, y: y1 + ny }, { x: x2 + nx, y: y2 + ny },
    { x: x2 - nx, y: y2 - ny }, { x: x1 - nx, y: y1 - ny },
  ], true);
  gfx.fillCircle(x1, y1, w / 2);
  gfx.fillCircle(x2, y2, w / 2);
}

function drawEnemy(gfx, cx, cy, h, alpha, p, fallT, dist) {
  const L = p.boss ? LOOK.boss : LOOK.vanlig;
  const t = c => dimma(c, dist);
  const footY = cy + h * 0.42;

  // Dödsanimation: hela figuren faller bakåt kring fotpunkten, 0 → 90°.
  gfx.save();
  gfx.translateCanvas(cx, footY);
  gfx.rotateCanvas(fallT * Math.PI / 2);
  gfx.translateCanvas(-cx, -footY);

  // --- Gång: samma takt som sidledsglidet ---------------------------------
  const aiming = p.boss && p.aimTimer > 0;
  const moving = p.swayAxis !== null && !aiming && p.state === 'active';
  const speedFactor = moving ? Math.abs(Math.cos(p.swayT)) : 0;
  const walkPhase   = p.swayT * 3;
  const swing       = Math.sin(walkPhase) * 0.35 * speedFactor;
  const bob         = Math.abs(Math.sin(walkPhase)) * h * 0.012 * speedFactor;

  const hipY      = cy + h * 0.08 - bob;
  const shoulderY = cy - h * 0.13 - bob;
  const headR     = h * (p.boss ? 0.105 : 0.095);
  const headY     = shoulderY - headR * 1.05;
  const axel  = h * L.axel;
  const midja = h * L.midja;

  // --- Glöd bakom figuren ---------------------------------------------------
  let glowA = alpha * (p.boss ? 0.28 : 0.14);
  let glowR = headR * 2.1;
  if (aiming) {
    const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 60);
    glowA = alpha * (0.35 + 0.45 * pulse);
    glowR = headR * (2.0 + 0.6 * pulse);
  }
  gfx.fillStyle(L.glod, glowA);
  gfx.fillCircle(cx, (headY + hipY) / 2, glowR);

  // --- Ben: lår + smalben med knäböj, kängor ------------------------------
  const benW = h * 0.06;
  const halvBen = (footY - hipY) / 2;
  const ben = (sida, vinkel, ton) => {
    const hx = cx + sida * midja * 0.65;
    const kx = hx + Math.sin(vinkel) * halvBen, ky = hipY + Math.cos(vinkel) * halvBen;
    const fx = kx + Math.sin(vinkel * 0.35) * halvBen, fy = ky + Math.cos(vinkel * 0.35) * halvBen;
    lem(gfx, hx, hipY, kx, ky, benW, t(L.byxor[ton]), alpha);
    lem(gfx, kx, ky, fx, fy, benW * 0.9, t(L.byxor[ton]), alpha);
    gfx.fillStyle(t(0x1a1410), alpha);                       // känga
    gfx.fillRoundedRect(fx - benW * 0.7, fy - benW * 0.35, benW * 1.5, benW * 0.75, benW * 0.3);
  };
  ben(-1,  0.12 + swing, 0);
  ben( 1, -0.12 - swing, 1);

  // --- Bål: trapets i två toner, rockskört och bälte -----------------------
  const halsY = shoulderY;
  gfx.fillStyle(t(L.rock[0]), alpha);
  gfx.fillPoints([
    { x: cx - axel, y: halsY }, { x: cx, y: halsY - h * 0.01 },
    { x: cx, y: hipY + h * 0.06 }, { x: cx - midja * 1.1, y: hipY + h * 0.06 },
  ], true);
  gfx.fillStyle(t(L.rock[1]), alpha);
  gfx.fillPoints([
    { x: cx, y: halsY - h * 0.01 }, { x: cx + axel, y: halsY },
    { x: cx + midja * 1.1, y: hipY + h * 0.06 }, { x: cx, y: hipY + h * 0.06 },
  ], true);
  // Axelpartier i hudton (boss: taggiga axlar)
  if (p.boss) {
    for (const s of [-1, 1]) {
      gfx.fillStyle(t(s < 0 ? L.hud[0] : L.hud[1]), alpha);
      gfx.fillTriangle(cx + s * axel * 0.55, halsY, cx + s * axel * 1.05, halsY,
                       cx + s * axel * 1.0,  halsY - h * 0.07);
    }
  }
  // Bälte med spänne
  gfx.fillStyle(t(0x15100c), alpha);
  gfx.fillRect(cx - midja * 1.05, hipY - h * 0.015, midja * 2.1, h * 0.03);
  gfx.fillStyle(t(p.boss ? 0xe8b84a : 0x9a8a6a), alpha);
  gfx.fillRect(cx - h * 0.018, hipY - h * 0.017, h * 0.036, h * 0.034);

  // --- Armar: överarm + underarm med armbåge, klor ------------------------
  const armW = h * 0.05;
  const halvArm = h * 0.13;
  const arm = (sida, vinkel, ton) => {
    const sx = cx + sida * axel * 0.9, sy = halsY + h * 0.02;
    let ex, ey, hx, hy;
    if (aiming) {
      // Bossen höjer armarna rakt upp — tydlig varning innan skottet
      ex = sx + sida * halvArm * 0.35; ey = sy - halvArm * 0.9;
      hx = ex + sida * halvArm * 0.15; hy = ey - halvArm * 0.95;
    } else {
      ex = sx + Math.sin(vinkel) * halvArm; ey = sy + Math.cos(vinkel) * halvArm;
      const v2 = vinkel * 0.5 + sida * 0.06;                 // lätt böjd armbåge
      hx = ex + Math.sin(v2) * halvArm; hy = ey + Math.cos(v2) * halvArm;
    }
    lem(gfx, sx, sy, ex, ey, armW, t(L.rock[ton]), alpha);  // ärm
    lem(gfx, ex, ey, hx, hy, armW * 0.8, t(L.hud[ton]), alpha);
    // Tre klor
    gfx.fillStyle(t(0xe8e0c8), alpha);
    const dir = aiming ? -1 : 1;
    for (const k of [-1, 0, 1]) {
      const bx = hx + k * armW * 0.3;
      gfx.fillTriangle(bx - armW * 0.13, hy, bx + armW * 0.13, hy,
                       bx + k * armW * 0.12, hy + dir * armW * 0.75);
    }
  };
  arm(-1, -0.12 - swing * 0.6, 0);
  arm( 1,  0.12 - swing * 0.6, 1);

  // --- Huvud ----------------------------------------------------------------
  // Spetsiga öron (vanlig) eller böjda horn (boss)
  for (const s of [-1, 1]) {
    gfx.fillStyle(t(s < 0 ? L.hud[0] : L.hud[1]), alpha);
    if (p.boss) {
      gfx.fillTriangle(cx + s * headR * 0.45, headY - headR * 0.6,
                       cx + s * headR * 0.95, headY - headR * 0.25,
                       cx + s * headR * 1.35, headY - headR * 1.9);
      gfx.fillStyle(t(0xe8dcc0), alpha);                       // ljusa hornspetsar
      gfx.fillTriangle(cx + s * headR * 1.08, headY - headR * 1.3,
                       cx + s * headR * 1.22, headY - headR * 1.25,
                       cx + s * headR * 1.35, headY - headR * 1.9);
    } else {
      gfx.fillTriangle(cx + s * headR * 0.8, headY - headR * 0.2,
                       cx + s * headR * 0.85, headY + headR * 0.3,
                       cx + s * headR * 1.6,  headY - headR * 0.55);
    }
  }
  // Skalle: ljus vänsterhalva, mörk högerhalva, käke under
  gfx.fillStyle(t(L.hud[1]), alpha);
  gfx.fillCircle(cx, headY, headR);
  gfx.fillStyle(t(L.hud[0]), alpha);
  gfx.slice(cx, headY, headR, Math.PI * 0.5, Math.PI * 1.5, false);
  gfx.fillPath();
  gfx.fillStyle(t(L.hud[1]), alpha);
  gfx.fillRoundedRect(cx - headR * 0.62, headY + headR * 0.35, headR * 1.24, headR * 0.8, headR * 0.3);

  // Ögonhålor, lysande ögon (påverkas inte av dimman)
  const eyeDX = headR * 0.4, eyeY = headY - headR * 0.05;
  gfx.fillStyle(0x0a0606, alpha);
  gfx.fillEllipse(cx - eyeDX, eyeY, headR * 0.5, headR * 0.34);
  gfx.fillEllipse(cx + eyeDX, eyeY, headR * 0.5, headR * 0.34);
  gfx.fillStyle(L.ogon, alpha * 0.35);
  gfx.fillCircle(cx - eyeDX, eyeY, headR * 0.26);
  gfx.fillCircle(cx + eyeDX, eyeY, headR * 0.26);
  gfx.fillStyle(L.ogon, alpha);
  gfx.fillCircle(cx - eyeDX, eyeY, headR * 0.12);
  gfx.fillCircle(cx + eyeDX, eyeY, headR * 0.12);

  // Arga ögonbryn som fyllda kilar
  gfx.fillStyle(t(0x1a0e0a), alpha);
  for (const s of [-1, 1]) {
    gfx.fillTriangle(cx + s * headR * 0.08, eyeY - headR * 0.2,
                     cx + s * headR * 0.75, eyeY - headR * 0.48,
                     cx + s * headR * 0.7,  eyeY - headR * 0.3);
  }

  // Mun med tänder
  const munY = headY + headR * 0.62, munW = headR * 0.75;
  gfx.fillStyle(0x140808, alpha);
  gfx.fillRect(cx - munW / 2, munY - headR * 0.1, munW, headR * 0.26);
  gfx.fillStyle(t(0xf0ead8), alpha);
  for (let i = 0; i < 4; i++) {
    const tx = cx - munW / 2 + munW * (i + 0.5) / 4;
    gfx.fillTriangle(tx - munW * 0.08, munY - headR * 0.1, tx + munW * 0.08, munY - headR * 0.1,
                     tx, munY + headR * 0.06);
  }

  gfx.restore();
}
