/**
 * Hill Climb Racing - Final Stable Engine
 */

// Polyfill for roundRect (compatibility for older browsers)
if (!CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
        if (typeof r === 'number') r = { tl: r, tr: r, br: r, bl: r };
        this.beginPath();
        this.moveTo(x + r.tl, y); this.lineTo(x + w - r.tl, y);
        this.quadraticCurveTo(x + w, y, x + w, y + r.tl);
        this.lineTo(x + w, y + h - r.tl);
        this.quadraticCurveTo(x + w, y + h, x + w - r.tl, y + h);
        this.lineTo(x + r.tl, y + h);
        this.quadraticCurveTo(x, y + h, x, y + h - r.tl);
        this.lineTo(x, y + r.tl);
        this.quadraticCurveTo(x, y, x + r.tl, y);
        this.closePath();
        return this;
    };
}

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');

// --- Configuration ---
const CONFIG = {
    GRAVITY: 0.25,
    AIR_RESISTANCE: 0.98,
    FPS: 60,
    FUEL_CONSUMPTION: 0.08,
    COIN_VALUE: 10,
    FUEL_VALUE: 30,
    ITEM_DISTANCE: 500,
};

// --- State ---
const state = {
    currentScreen: 'main-menu',
    distance: 0,
    coins: parseInt(localStorage.getItem('hcr_coins')) || 0,
    highScore: parseInt(localStorage.getItem('hcr_highScore')) || 0,
    isPaused: false,
    antiGravity: false,
    difficulty: 'medium',
    unlockedCars: ['JEEP'],
    selectedCarIndex: 0,
    isGameOver: false,
    fuel: 100,
    theme: 'grassland',
    soundEnabled: true,
};

try {
    const saved = localStorage.getItem('hcr_unlocked');
    if (saved) state.unlockedCars = JSON.parse(saved);
} catch (e) { console.warn("Storage access denied"); }

// Input
let touchGas = false;
let touchBrake = false;
const keys = {};

const CAR_MODELS = [
    { name: 'JEEP', torque: 0.9, mass: 1.0, suspension: 0.4, fuelCapacity: 100, cost: 0, color: '#f1c40f', unlocked: true },
    { name: 'SPORTS CAR', torque: 1.5, mass: 0.7, suspension: 0.3, fuelCapacity: 80, cost: 500, color: '#e74c3c', unlocked: false },
    { name: 'MONSTER TRUCK', torque: 1.8, mass: 1.5, suspension: 0.8, fuelCapacity: 150, cost: 1000, color: '#2ecc71', unlocked: false }
];
CAR_MODELS.forEach(car => car.unlocked = state.unlockedCars.includes(car.name));

// --- Sound Manager ---
const Sound = {
    ctx: null, engineOsc: null, engineGain: null,
    init() {
        if (this.ctx) return;
        try {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();

            // Engine Oscillator 1 (Main Rumble)
            this.engineOsc = this.ctx.createOscillator();
            this.engineGain = this.ctx.createGain();
            this.engineOsc.type = 'sawtooth';

            // Engine Oscillator 2 (Mechanical Whine)
            this.engineOsc2 = this.ctx.createOscillator();
            this.engineGain2 = this.ctx.createGain();
            this.engineOsc2.type = 'square';

            this.engineOsc.frequency.setValueAtTime(50, this.ctx.currentTime);
            this.engineGain.gain.setValueAtTime(0, this.ctx.currentTime);
            this.engineOsc2.frequency.setValueAtTime(25, this.ctx.currentTime);
            this.engineGain2.gain.setValueAtTime(0, this.ctx.currentTime);

            this.engineOsc.connect(this.engineGain);
            this.engineOsc2.connect(this.engineGain2);
            this.engineGain.connect(this.ctx.destination);
            this.engineGain2.connect(this.ctx.destination);

            this.engineOsc.start();
            this.engineOsc2.start();
        } catch (e) { console.warn("Audio failed"); }
    },
    setEngine(speed) {
        if (!this.ctx || !state.soundEnabled) return;
        if (this.ctx.state === 'suspended') this.ctx.resume();

        const baseFreq = 30 + speed * 120;
        this.engineOsc.frequency.setTargetAtTime(baseFreq, this.ctx.currentTime, 0.1);
        this.engineOsc2.frequency.setTargetAtTime(baseFreq * 0.5, this.ctx.currentTime, 0.1);

        const volume = state.currentScreen === 'hud' ? (0.04 + speed * 0.08) : 0;
        this.engineGain.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.1);
        this.engineGain2.gain.setTargetAtTime(volume * 0.3, this.ctx.currentTime, 0.1);
    },
    playCollect() {
        if (!this.ctx || !state.soundEnabled) return;
        const o = this.ctx.createOscillator(), g = this.ctx.createGain();
        o.frequency.setValueAtTime(800, this.ctx.currentTime);
        g.gain.setValueAtTime(0.1, this.ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + 0.1);
        o.connect(g); g.connect(this.ctx.destination);
        o.start(); o.stop(this.ctx.currentTime + 0.1);
    }
};

// --- Particles ---
class Particle {
    constructor(x, y, color) {
        this.x = x; this.y = y; this.vx = (Math.random() - 0.5) * 5; this.vy = (Math.random() - 0.5) * 5;
        this.life = 1.0; this.color = color; this.size = Math.random() * 5 + 2;
    }
    update() { this.x += this.vx; this.y += this.vy; this.life -= 0.02; }
    draw(offsetX) { ctx.globalAlpha = this.life; ctx.fillStyle = this.color; ctx.beginPath(); ctx.arc(this.x - offsetX, this.y, this.size, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1; }
}

// --- Logic ---
const lerp = (a, b, t) => a + (b - a) * t;

class Terrain {
    constructor() { this.points = []; this.segmentWidth = 40; this.nextX = 0; this.generatePoints(100); }
    generatePoints(count) {
        for (let i = 0; i < count; i++) {
            const x = this.nextX;
            let n = Math.sin(x * 0.01) * 35 + Math.sin(x * 0.005) * 70 + Math.sin(x * 0.002) * 110;

            // Theme specific profiles
            if (state.theme === 'mountain') {
                n = Math.sin(x * 0.008) * 80 + Math.sin(x * 0.004) * 150 + Math.abs(Math.cos(x * 0.001)) * 200;
            } else if (state.theme === 'volcano') {
                // Jagged, spiky terrain
                n = Math.sin(x * 0.01) * 40 + Math.abs(Math.sin(x * 0.02)) * 80;
                if (Math.random() > 0.95) n -= 150; // Random lava pits/spikes
            }

            if (state.difficulty === 'hard') n *= 1.6;
            if (state.difficulty === 'easy') n *= 0.6;

            this.points.push({ x, y: canvas.height * 0.72 + n });
            this.nextX += this.segmentWidth;
        }
    }
    getY(x) { const i = Math.floor(x / this.segmentWidth); const p1 = this.points[i], p2 = this.points[i + 1]; return p1 && p2 ? lerp(p1.y, p2.y, (x - p1.x) / this.segmentWidth) : canvas.height; }
    getNormal(x) { return Math.atan2(this.getY(x + 5) - this.getY(x - 5), 10); }
    draw(offsetX) {
        const theme = {
            grassland: { g: '#3d2b1f', t: '#2ecc71' },
            desert: { g: '#964b00', t: '#f39c12' },
            snow: { g: '#1a252f', t: '#ecf0f1' },
            mountain: { g: '#2c3e50', t: '#95a5a6' },
            volcano: { g: '#1a1a1a', t: '#e74c3c' }
        }[state.theme] || { g: '#3d2b1f', t: '#2ecc71' };

        ctx.beginPath(); ctx.moveTo(this.points[0].x - offsetX, canvas.height);
        for (let p of this.points) if (p.x - offsetX > -100 && p.x - offsetX < canvas.width + 100) ctx.lineTo(p.x - offsetX, p.y);
        ctx.lineTo(this.points[this.points.length - 1].x - offsetX, canvas.height);
        ctx.fillStyle = theme.g; ctx.fill(); ctx.strokeStyle = theme.t; ctx.lineWidth = 10; ctx.stroke();
    }
    update(off) { if (this.nextX - off < canvas.width + 800) this.generatePoints(20); if (this.points.length > 500) this.points.splice(0, 50); }
}

class Wheel {
    constructor(x, y, r) { this.x = x; this.y = y; this.vx = 0; this.vy = 0; this.r = r; this.a = 0; this.onG = false; }
    update(ter, g, t) {
        this.vy += g; this.x += this.vx; this.y += this.vy; const gy = ter.getY(this.x);
        if (this.y > gy - this.r) { this.y = gy - this.r; this.onG = true; const s = ter.getNormal(this.x); this.vx += Math.cos(s) * t; this.vy += Math.sin(s) * t; this.vx *= 0.94; this.vy *= 0.94; this.a += this.vx / this.r; }
        else this.onG = false; this.vx *= CONFIG.AIR_RESISTANCE;
    }
    draw(off) { ctx.save(); ctx.translate(this.x - off, this.y); ctx.rotate(this.a); ctx.beginPath(); ctx.arc(0, 0, this.r, 0, Math.PI * 2); ctx.fillStyle = '#222'; ctx.fill(); ctx.strokeStyle = '#555'; ctx.lineWidth = 4; ctx.stroke(); ctx.restore(); }
}

class Car {
    constructor(m) {
        this.m = m;
        this.x = 200;
        this.y = 100; // Back to top
        this.w1 = new Wheel(this.x - 35, this.y + 20, 18);
        this.w2 = new Wheel(this.x + 35, this.y + 20, 18);
        this.isC = false;
        this.a = 0;
    }
    update(ter, ps) {
        if (this.isC) return;
        const g = state.antiGravity ? -0.05 : CONFIG.GRAVITY;
        let t = 0;

        // Comprehensive input check
        const isGas = keys['ArrowRight'] || keys['KeyD'] || keys['PageUp'] || keys['Home'] || touchGas;
        const isBrake = keys['ArrowLeft'] || keys['KeyA'] || keys['PageDown'] || keys['End'] || touchBrake;

        if (state.fuel > 0 && isGas) {
            t = this.m.torque;
            state.fuel -= CONFIG.FUEL_CONSUMPTION;
        }
        else if (isBrake) {
            t = -this.m.torque * 0.6;
        }

        this.w1.update(ter, g, t); this.w2.update(ter, g, t);

        const dx = this.w2.x - this.w1.x, dy = this.w2.y - this.w1.y, dist = Math.hypot(dx, dy), s = (dist - 75) * this.m.suspension;
        this.w1.vx += dx / dist * s * 0.1; this.w1.vy += dy / dist * s * 0.1; this.w2.vx -= dx / dist * s * 0.1; this.w2.vy -= dy / dist * s * 0.1;

        this.x = (this.w1.x + this.w2.x) / 2;
        this.y = (this.w1.y + this.w2.y) / 2 - 20;
        this.a = Math.atan2(dy, dx);

        if (this.w1.onG || this.w2.onG) Sound.setEngine(Math.abs(this.w1.vx) / 10);
        else Sound.setEngine(0.1);

        if (this.w1.onG && Math.abs(this.w1.vx) > 2) ps.push(new Particle(this.w1.x, this.w1.y + 15, '#888'));

        if (Math.abs(this.a) > Math.PI * 0.78 && (this.w1.onG || this.w2.onG)) {
            this.isC = true;
            handleGameOver("CRASHED!");
            for (let i = 0; i < 20; i++) ps.push(new Particle(this.x, this.y, '#e74c3c'));
        }
    }
    draw(offsetX) {
        this.w1.draw(offsetX); this.w2.draw(offsetX);
        ctx.save(); ctx.translate(this.x - offsetX, this.y); ctx.rotate(this.a);

        const m = this.m;
        ctx.fillStyle = m.color;

        if (m.name === 'JEEP') {
            // Main body
            ctx.beginPath(); ctx.roundRect(-45, -15, 90, 25, 5); ctx.fill();
            // Hood
            ctx.fillRect(-10, -25, 55, 10);
            // Grill/Headlights
            ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(40, -10, 5, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#333'; ctx.fillRect(43, -15, 2, 12);
            // Cabin/Roll bars
            ctx.strokeStyle = '#222'; ctx.lineWidth = 3;
            ctx.beginPath(); ctx.moveTo(-35, -15); ctx.lineTo(-20, -40); ctx.lineTo(10, -40); ctx.lineTo(10, -15); ctx.stroke();
        }
        else if (m.name === 'SPORTS CAR') {
            // Sleek Body
            ctx.beginPath();
            ctx.moveTo(-50, 10); ctx.lineTo(50, 10); ctx.lineTo(45, -5); ctx.lineTo(20, -15);
            ctx.lineTo(-20, -15); ctx.lineTo(-45, -5); ctx.closePath(); ctx.fill();
            // Aerodynamic roof
            ctx.fillStyle = 'rgba(0,0,0,0.5)';
            ctx.beginPath(); ctx.moveTo(-15, -15); ctx.lineTo(-5, -30); ctx.lineTo(15, -30); ctx.lineTo(25, -15); ctx.fill();
            // Spoiler
            ctx.fillStyle = '#222'; ctx.fillRect(-48, -20, 10, 3); ctx.fillRect(-45, -17, 3, 7);
            // Lights
            ctx.fillStyle = '#ffff00'; ctx.fillRect(42, -3, 6, 4);
        }
        else if (m.name === 'MONSTER TRUCK') {
            // Chunky Truck Body
            ctx.beginPath(); ctx.roundRect(-45, -25, 90, 30, 8); ctx.fill();
            // High Cabin
            ctx.fillStyle = 'rgba(0,0,0,0.5)';
            ctx.beginPath(); ctx.moveTo(-15, -25); ctx.lineTo(-5, -45); ctx.lineTo(20, -45); ctx.lineTo(30, -25); ctx.fill();
            // Roll Cage / Roof Lights
            ctx.strokeStyle = '#444'; ctx.lineWidth = 2;
            ctx.strokeRect(-10, -48, 30, 3);
            // Exhaust
            ctx.fillStyle = '#777'; ctx.fillRect(-35, -45, 6, 20);
        }

        // Driver silhouette
        ctx.fillStyle = '#222';
        ctx.beginPath(); ctx.arc(0, -25, 6, 0, Math.PI * 2); ctx.fill(); // Head

        ctx.restore();
    }
}

// --- Weather Particles ---
class WeatherParticle {
    constructor() {
        this.reset();
    }
    reset() {
        this.x = Math.random() * canvas.width;
        this.y = -20;
        this.vy = Math.random() * 2 + 1;
        this.vx = (Math.random() - 0.5) * 1;
        this.size = Math.random() * 4 + 1;
        this.color = state.theme === 'snow' ? '#fff' : '#ff4500';
    }
    update() {
        this.y += this.vy;
        this.x += this.vx;
        if (this.y > canvas.height) this.reset();
    }
    draw() {
        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        ctx.fill();
    }
}

const game = {
    t: null, c: null, i: [], ps: [], wps: [], cx: 0, lx: 400,
    init() {
        this.t = new Terrain();
        this.c = new Car(CAR_MODELS[state.selectedCarIndex]);
        for (let i = 0; i < 50; i++) this.wps.push(new WeatherParticle());
        this.loop();
    },
    restart() {
        state.fuel = 100; state.distance = 0; state.isGameOver = false; state.isPaused = false;
        this.t = new Terrain();
        this.c = new Car(CAR_MODELS[state.selectedCarIndex]);
        this.i = []; this.ps = []; this.cx = 0; this.lx = 400;
        showScreen('hud');
    },
    update() {
        // ALWAYS update weather so it's visible in menus
        if (state.theme === 'snow' || state.theme === 'volcano') {
            this.wps.forEach(wp => wp.update());
        }

        if (state.isPaused || state.isGameOver || state.currentScreen !== 'hud') return;

        this.c.update(this.t, this.ps);
        this.t.update(this.cx);
        this.cx = lerp(this.cx, this.c.x - canvas.width * 0.3, 0.1);

        if (this.c.x > this.lx) {
            this.i.push({ x: this.c.x + 800, y: this.t.getY(this.c.x + 800), type: Math.random() > 0.8 ? 'fuel' : 'coin', collected: false, anim: 0 });
            this.lx += CONFIG.ITEM_DISTANCE;
        }

        this.i.forEach(item => {
            if (!item.collected && Math.hypot(this.c.x - item.x, this.c.y - item.y) < 60) {
                item.collected = true;
                Sound.playCollect();
                if (item.type === 'coin') {
                    state.coins += CONFIG.COIN_VALUE;
                    localStorage.setItem('hcr_coins', state.coins);
                } else state.fuel = 100;
            }
        });

        this.ps.forEach((p, i) => { p.update(); if (p.life <= 0) this.ps.splice(i, 1); });

        state.distance = Math.floor(Math.max(state.distance, this.c.x / 10));
        if (state.fuel <= 0) handleGameOver("OUT OF FUEL!");
        updateHUD();
    },
    draw() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const bgColors = {
            grassland: '#87CEEB',
            desert: '#f1c40f',
            snow: '#a5d6f1',
            mountain: '#34495e',
            volcano: '#1a1a1a'
        };
        ctx.fillStyle = bgColors[state.theme] || '#87CEEB';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = 'rgba(255,255,255,0.5)'; for (let j = 0; j < 5; j++) { ctx.beginPath(); ctx.arc((j * 600 - this.cx * 0.1) % 3000, 100 + j * 20, 50, 0, Math.PI * 2); ctx.fill(); }
        this.t.draw(this.cx);

        // Weather
        if (state.theme === 'snow' || state.theme === 'volcano') {
            this.wps.forEach(wp => wp.draw());
        }

        this.i.forEach(item => { if (item.collected) return; item.anim += 0.1; ctx.save(); ctx.translate(item.x - this.cx, item.y - 45 + Math.sin(item.anim) * 8); if (item.type === 'coin') { ctx.fillStyle = 'gold'; ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = 'black'; ctx.fillText('$', -4, 5); } else { ctx.fillStyle = 'red'; ctx.fillRect(-12, -15, 24, 30); ctx.fillStyle = 'white'; ctx.fillText('F', -4, 5); } ctx.restore(); });
        this.ps.forEach(p => p.draw(this.cx)); this.c.draw(this.cx);
    },
    loop() { this.update(); this.draw(); requestAnimationFrame(() => this.loop()); }
};

function updateHUD() { document.getElementById('current-distance').textContent = `${state.distance}m`; document.getElementById('coin-count').textContent = state.coins; const f = document.getElementById('fuel-fill'); f.style.width = `${state.fuel}%`; f.style.backgroundColor = state.fuel < 25 ? '#e74c3c' : '#2ecc71'; }
function handleGameOver(msg) { state.isGameOver = true; Sound.setEngine(0); document.getElementById('crash-title').textContent = msg; document.getElementById('final-distance').textContent = state.distance; document.getElementById('final-coins').textContent = state.coins; if (state.distance > state.highScore) { state.highScore = state.distance; localStorage.setItem('hcr_highScore', state.highScore); } showScreen('game-over'); }
function showScreen(id) {
    state.currentScreen = id; // IMPORTANT: Update state
    document.querySelectorAll('.menu-screen').forEach(s => s.classList.add('hidden'));
    document.getElementById('hud').classList.add('hidden');
    document.getElementById('mobile-controls').classList.add('hidden');
    if (id === 'hud') {
        document.getElementById('hud').classList.remove('hidden');
        document.getElementById('mobile-controls').classList.remove('hidden');
    } else document.getElementById(id).classList.remove('hidden');
    if (id === 'main-menu') document.getElementById('menu-high-score').textContent = state.highScore;
    if (id === 'garage-screen') renderGarage();
}
function renderGarage() {
    const car = CAR_MODELS[state.selectedCarIndex];
    document.getElementById('car-name').textContent = car.name;
    document.getElementById('stat-speed').style.width = `${car.torque * 50}%`;
    document.getElementById('stat-suspension').style.width = `${car.suspension * 100}%`;
    document.getElementById('stat-fuel').style.width = `${car.fuelCapacity / 2}%`;
    const btn = document.getElementById('select-car');
    btn.textContent = car.unlocked ? 'PLAY' : `UNLOCK ($${car.cost})`;

    const gc = document.getElementById('garage-car-canvas'), gctx = gc.getContext('2d');
    gc.width = 300; gc.height = 130;
    gctx.clearRect(0, 0, 300, 130);
    gctx.save(); gctx.translate(150, 70); gctx.scale(1.5, 1.5);

    // Use same drawing logic as game for consistency
    gctx.fillStyle = car.color;
    if (car.name === 'JEEP') {
        gctx.beginPath(); gctx.roundRect(-45, -15, 90, 25, 5); gctx.fill();
        gctx.fillRect(-10, -25, 55, 10);
        gctx.fillStyle = '#fff'; gctx.beginPath(); gctx.arc(40, -10, 5, 0, Math.PI * 2); gctx.fill();
        gctx.strokeStyle = '#222'; gctx.lineWidth = 2;
        gctx.beginPath(); gctx.moveTo(-35, -15); gctx.lineTo(-20, -40); gctx.lineTo(10, -40); gctx.lineTo(10, -15); gctx.stroke();
    } else if (car.name === 'SPORTS CAR') {
        gctx.beginPath(); gctx.moveTo(-50, 10); gctx.lineTo(50, 10); gctx.lineTo(45, -5); gctx.lineTo(20, -15); gctx.lineTo(-20, -15); gctx.lineTo(-45, -5); gctx.closePath(); gctx.fill();
        gctx.fillStyle = 'rgba(0,0,0,0.5)'; gctx.beginPath(); gctx.moveTo(-15, -15); gctx.lineTo(-5, -30); gctx.lineTo(15, -30); gctx.lineTo(25, -15); gctx.fill();
        gctx.fillStyle = '#222'; gctx.fillRect(-48, -20, 10, 3);
    } else {
        gctx.beginPath(); gctx.roundRect(-45, -25, 90, 30, 8); gctx.fill();
        gctx.fillStyle = 'rgba(0,0,0,0.5)'; gctx.beginPath(); gctx.moveTo(-15, -25); gctx.lineTo(-5, -45); gctx.lineTo(20, -45); gctx.lineTo(30, -25); gctx.fill();
        gctx.fillStyle = '#777'; gctx.fillRect(-35, -45, 6, 20);
    }

    // Wheels for preview
    const r = 18;
    gctx.fillStyle = '#222';
    gctx.beginPath(); gctx.arc(-35, 15, r, 0, Math.PI * 2); gctx.fill();
    gctx.beginPath(); gctx.arc(35, 15, r, 0, Math.PI * 2); gctx.fill();

    gctx.restore();
}

window.addEventListener('keydown', (e) => {
    keys[e.code] = true;
    // Auto-start game if on menu and a control key is pressed
    if (state.currentScreen === 'main-menu') {
        const startKeys = ['ArrowRight', 'KeyD', 'PageUp', 'Home', 'ArrowLeft', 'KeyA', 'PageDown', 'End', 'Enter', 'Space'];
        if (startKeys.includes(e.code)) {
            game.restart();
        }
    }
});
window.addEventListener('keyup', (e) => keys[e.code] = false);
const startAudio = () => { Sound.init(); window.removeEventListener('click', startAudio); window.removeEventListener('touchstart', startAudio); };
window.addEventListener('click', startAudio); window.addEventListener('touchstart', startAudio);

document.getElementById('gas-btn').onpointerdown = (e) => { e.preventDefault(); touchGas = true; };
document.getElementById('gas-btn').onpointerup = (e) => { e.preventDefault(); touchGas = false; };
document.getElementById('brake-btn').onpointerdown = (e) => { e.preventDefault(); touchBrake = true; };
document.getElementById('brake-btn').onpointerup = (e) => { e.preventDefault(); touchBrake = false; };
document.getElementById('gas-btn').onpointerleave = () => { touchGas = false; };
document.getElementById('brake-btn').onpointerleave = () => { touchBrake = false; };

document.getElementById('play-btn').onclick = () => game.restart();
document.getElementById('garage-btn').onclick = () => showScreen('garage-screen');
document.getElementById('settings-btn').onclick = () => showScreen('settings-screen');
document.getElementById('garage-back').onclick = () => showScreen('main-menu');
document.getElementById('garage-play').onclick = () => game.restart();
document.getElementById('settings-back').onclick = () => showScreen('main-menu');
document.getElementById('settings-play').onclick = () => game.restart();
document.getElementById('restart-btn').onclick = () => game.restart();
document.getElementById('menu-btn').onclick = () => showScreen('main-menu');
document.getElementById('pause-btn').onclick = () => { state.isPaused = true; showScreen('pause-screen'); };
document.getElementById('resume-btn').onclick = () => { state.isPaused = false; showScreen('hud'); };
document.getElementById('pause-restart-btn').onclick = () => game.restart();
document.getElementById('pause-menu-btn').onclick = () => showScreen('main-menu');
document.getElementById('ag-toggle').onclick = (e) => { state.antiGravity = !state.antiGravity; e.target.textContent = state.antiGravity ? "ON" : "OFF"; e.target.className = state.antiGravity ? "toggle-btn on" : "toggle-btn off"; };
document.getElementById('theme-select').onchange = (e) => {
    state.theme = e.target.value;
    // Re-generate terrain points for immediate visual update
    if (game.t) {
        game.t = new Terrain();
    }
    // Update weather
    if (game.wps) {
        game.wps.forEach(wp => wp.reset());
    }
    game.draw(); // Force immediate redraw
};
document.getElementById('difficulty-select').onchange = (e) => state.difficulty = e.target.value;
document.getElementById('volume-slider').oninput = (e) => { if (Sound.engineGain) Sound.engineGain.gain.setTargetAtTime(e.target.value / 1000, Sound.ctx.currentTime, 0.1); };
document.getElementById('sound-toggle').onclick = (e) => { state.soundEnabled = !state.soundEnabled; e.target.textContent = state.soundEnabled ? "ON" : "OFF"; e.target.className = state.soundEnabled ? "toggle-btn on" : "toggle-btn off"; };

document.getElementById('select-car').onclick = () => {
    const car = CAR_MODELS[state.selectedCarIndex];
    if (car.unlocked) game.restart();
    else if (state.coins >= car.cost) { state.coins -= car.cost; car.unlocked = true; state.unlockedCars.push(car.name); localStorage.setItem('hcr_coins', state.coins); localStorage.setItem('hcr_unlocked', JSON.stringify(state.unlockedCars)); renderGarage(); }
    else alert("Need more coins!");
};
document.getElementById('next-car').onclick = () => { state.selectedCarIndex = (state.selectedCarIndex + 1) % CAR_MODELS.length; renderGarage(); };
document.getElementById('prev-car').onclick = () => { state.selectedCarIndex = (state.selectedCarIndex - 1 + CAR_MODELS.length) % CAR_MODELS.length; renderGarage(); };

window.onresize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
window.dispatchEvent(new Event('resize'));
game.init();
showScreen('main-menu');
