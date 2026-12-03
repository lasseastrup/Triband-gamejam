// The skate shop's stickers, drawn in code (new art, 90s skate-shop counter style): each is drawn centred at (0, 0),
// `size` wide, with the white die-cut border real stickers have. No real brands or places.
export const STICKERS = [
	{ id: 'kickturn', label: 'Kickturn' }, { id: 'footprint', label: 'Big Foot' }, { id: 'smiley', label: 'Smiley' },
	{ id: 'bolt', label: 'Bolt' }, { id: 'star', label: 'Star' }, { id: 'flame', label: 'Flame' }, { id: 'alien', label: 'Alien' },
	{ id: 'eightball', label: '8-Ball' }, { id: 'pizza', label: 'Pizza' }, { id: 'cassette', label: 'Tape' },
	{ id: 'rad', label: 'RAD!' }, { id: 'cherry', label: 'Cherries' }, { id: 'eye', label: 'Eyeball' },
	{ id: 'flamingo', label: 'Flamingo' }, { id: 'pine', label: 'Pine' }, { id: 'shred', label: 'Shred' },
	{ id: 'mushroom', label: 'Shroom' }, { id: 'valley', label: 'The Valley' },
];

const FONT = "'Bree Serif', serif";

function outline(g, path, border, fill) {
	g.save();
	g.lineJoin = 'round';
	g.lineWidth = border * 2;
	g.strokeStyle = '#fcfcf6';
	path();
	g.stroke();
	g.fillStyle = '#fcfcf6';
	g.fill();
	g.restore();
	g.fillStyle = fill;
	path();
	g.fill();
}

const circle = (g, x, y, r) => () => {
	g.beginPath();
	g.arc(x, y, r, 0, Math.PI * 2);
};
const rrect = (g, x, y, w, h, r) => () => {
	g.beginPath();
	g.roundRect(x, y, w, h, r);
};

function text(g, str, x, y, px, fill, stroke = null, weight = '') {
	g.font = `${weight} ${px}px ${FONT}`;
	g.textAlign = 'center';
	g.textBaseline = 'middle';
	if (stroke) {
		g.lineWidth = px * 0.18;
		g.lineJoin = 'round';
		g.strokeStyle = stroke;
		g.strokeText(str, x, y);
	}
	g.fillStyle = fill;
	g.fillText(str, x, y);
}

function starPath(g, cx, cy, r, inner = 0.45, points = 5) {
	return () => {
		g.beginPath();
		for (let i = 0; i < points * 2; i++) {
			const a = -Math.PI / 2 + (i * Math.PI) / points;
			const rr = i % 2 ? r * inner : r;
			g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
		}
		g.closePath();
	};
}

export function drawSticker(g, id, size) {
	const s = size / 2;
	const b = size * 0.045; // die-cut border
	switch (id) {
		case 'kickturn': {
			outline(g, rrect(g, -s, -s * 0.38, size, s * 0.76, s * 0.18), b, '#1c1c1c');
			text(g, 'KICKTURN', 0, -s * 0.02, s * 0.36, '#fcfcf6');
			g.fillStyle = '#d6372e';
			g.fillRect(-s * 0.72, s * 0.2, s * 1.44, s * 0.07);
			break;
		}
		case 'footprint': {
			// A big hairy foot, five round toes: Sasquatch was here.
			const foot = () => {
				g.beginPath();
				g.ellipse(0, s * 0.18, s * 0.42, s * 0.62, 0, 0, Math.PI * 2);
			};
			outline(g, foot, b, '#5a3a24');
			const toes = [[-0.38, -0.55, 0.15], [-0.15, -0.72, 0.16], [0.1, -0.74, 0.16], [0.32, -0.62, 0.14], [0.47, -0.42, 0.12]];
			for (const [x, y, r] of toes) outline(g, circle(g, x * s, y * s, r * s), b * 0.7, '#5a3a24');
			break;
		}
		case 'smiley': {
			outline(g, circle(g, 0, 0, s * 0.9), b, '#f6cf3b');
			g.fillStyle = '#1c1c1c';
			g.beginPath();
			g.ellipse(-s * 0.3, -s * 0.22, s * 0.09, s * 0.17, 0, 0, Math.PI * 2);
			g.ellipse(s * 0.3, -s * 0.22, s * 0.09, s * 0.17, 0, 0, Math.PI * 2);
			g.fill();
			g.lineWidth = s * 0.09;
			g.strokeStyle = '#1c1c1c';
			g.beginPath();
			g.arc(0, s * 0.05, s * 0.5, 0.15 * Math.PI, 0.85 * Math.PI);
			g.stroke();
			g.fillStyle = '#e0505a';
			g.beginPath();
			g.ellipse(s * 0.12, s * 0.58, s * 0.13, s * 0.16, 0.3, 0, Math.PI * 2);
			g.fill();
			break;
		}
		case 'bolt': {
			const p = () => {
				g.beginPath();
				g.moveTo(s * 0.2, -s);
				g.lineTo(-s * 0.55, s * 0.12);
				g.lineTo(-s * 0.02, s * 0.12);
				g.lineTo(-s * 0.3, s);
				g.lineTo(s * 0.6, -s * 0.2);
				g.lineTo(s * 0.06, -s * 0.2);
				g.lineTo(s * 0.45, -s);
				g.closePath();
			};
			outline(g, p, b, '#f6cf3b');
			g.lineWidth = s * 0.05;
			g.strokeStyle = '#1c1c1c';
			p();
			g.stroke();
			break;
		}
		case 'star':
			outline(g, starPath(g, 0, s * 0.05, s * 0.95), b, '#d6372e');
			outline(g, starPath(g, 0, s * 0.05, s * 0.45), 0, '#fcfcf6');
			break;
		case 'flame': {
			const p = () => {
				g.beginPath();
				g.moveTo(0, s);
				g.bezierCurveTo(-s * 0.9, s * 0.6, -s * 0.5, -s * 0.1, -s * 0.2, -s * 0.5);
				g.bezierCurveTo(-s * 0.15, -s * 0.1, 0, -s * 0.2, s * 0.05, -s);
				g.bezierCurveTo(s * 0.5, -s * 0.4, s * 0.95, s * 0.3, 0, s);
				g.closePath();
			};
			outline(g, p, b, '#ef7d2a');
			g.save();
			g.scale(0.55, 0.6);
			g.translate(0, s * 0.55);
			g.fillStyle = '#f6cf3b';
			p();
			g.fill();
			g.restore();
			break;
		}
		case 'alien': {
			const head = () => {
				g.beginPath();
				g.moveTo(0, s);
				g.bezierCurveTo(-s * 0.4, s * 0.9, -s * 0.95, 0, -s * 0.85, -s * 0.45);
				g.bezierCurveTo(-s * 0.7, -s, s * 0.7, -s, s * 0.85, -s * 0.45);
				g.bezierCurveTo(s * 0.95, 0, s * 0.4, s * 0.9, 0, s);
				g.closePath();
			};
			outline(g, head, b, '#7fcf5a');
			g.fillStyle = '#16181a';
			for (const sx of [-1, 1]) {
				g.beginPath();
				g.ellipse(sx * s * 0.38, -s * 0.12, s * 0.3, s * 0.15, sx * 0.55, 0, Math.PI * 2);
				g.fill();
			}
			break;
		}
		case 'eightball':
			outline(g, circle(g, 0, 0, s * 0.92), b, '#16181a');
			outline(g, circle(g, -s * 0.12, -s * 0.15, s * 0.4), 0, '#fcfcf6');
			text(g, '8', -s * 0.12, -s * 0.12, s * 0.55, '#16181a');
			break;
		case 'pizza': {
			const slice = () => {
				g.beginPath();
				g.moveTo(0, s);
				g.lineTo(-s * 0.8, -s * 0.65);
				g.quadraticCurveTo(0, -s * 1.05, s * 0.8, -s * 0.65);
				g.closePath();
			};
			outline(g, slice, b, '#f2c14e');
			g.fillStyle = '#c98a3a';
			g.beginPath();
			g.moveTo(-s * 0.8, -s * 0.65);
			g.quadraticCurveTo(0, -s * 1.05, s * 0.8, -s * 0.65);
			g.quadraticCurveTo(0, -s * 0.8, -s * 0.8, -s * 0.65);
			g.fill();
			g.fillStyle = '#c83b2e';
			for (const [x, y] of [[-0.25, -0.35], [0.22, -0.3], [0, 0.1], [-0.1, 0.5]]) {
				g.beginPath();
				g.arc(x * s, y * s, s * 0.13, 0, Math.PI * 2);
				g.fill();
			}
			break;
		}
		case 'cassette': {
			outline(g, rrect(g, -s, -s * 0.62, size, s * 1.24, s * 0.12), b, '#2d2f33');
			g.fillStyle = '#f2c14e';
			g.fillRect(-s * 0.82, -s * 0.48, s * 1.64, s * 0.5);
			g.fillStyle = '#2d2f33';
			g.beginPath();
			g.arc(-s * 0.4, -s * 0.22, s * 0.16, 0, Math.PI * 2);
			g.arc(s * 0.4, -s * 0.22, s * 0.16, 0, Math.PI * 2);
			g.fill();
			text(g, 'MIX', 0, s * 0.3, s * 0.28, '#fcfcf6');
			break;
		}
		case 'rad':
			outline(g, starPath(g, 0, 0, s, 0.72, 12), b, '#e0505a');
			text(g, 'RAD!', 0, s * 0.05, s * 0.52, '#fcfcf6', '#1c1c1c');
			break;
		case 'cherry': {
			g.lineWidth = s * 0.08;
			g.strokeStyle = '#2f6b2b';
			g.beginPath();
			g.moveTo(-s * 0.35, s * 0.25);
			g.quadraticCurveTo(-s * 0.2, -s * 0.5, s * 0.25, -s * 0.85);
			g.moveTo(s * 0.4, s * 0.15);
			g.quadraticCurveTo(s * 0.3, -s * 0.4, s * 0.25, -s * 0.85);
			g.stroke();
			outline(g, circle(g, -s * 0.38, s * 0.48, s * 0.42), b, '#c8202e');
			outline(g, circle(g, s * 0.42, s * 0.42, s * 0.42), b, '#c8202e');
			break;
		}
		case 'eye':
			outline(g, circle(g, 0, 0, s * 0.92), b, '#fcfcf6');
			outline(g, circle(g, s * 0.1, 0, s * 0.45), 0, '#3f8fd6');
			outline(g, circle(g, s * 0.12, 0, s * 0.22), 0, '#111');
			g.strokeStyle = '#d6372e';
			g.lineWidth = s * 0.03;
			for (let i = 0; i < 6; i++) {
				const a = (i / 6) * Math.PI * 2;
				g.beginPath();
				g.moveTo(Math.cos(a) * s * 0.9, Math.sin(a) * s * 0.9);
				g.lineTo(Math.cos(a + 0.2) * s * 0.6, Math.sin(a + 0.2) * s * 0.6);
				g.stroke();
			}
			break;
		case 'flamingo': {
			const body = () => {
				g.beginPath();
				g.ellipse(-s * 0.1, s * 0.05, s * 0.45, s * 0.3, -0.2, 0, Math.PI * 2);
			};
			g.strokeStyle = '#fcfcf6';
			g.lineWidth = s * 0.22;
			g.lineCap = 'round';
			g.beginPath();
			g.moveTo(s * 0.15, -s * 0.05);
			g.quadraticCurveTo(s * 0.55, -s * 0.5, s * 0.25, -s * 0.8);
			g.moveTo(-s * 0.1, s * 0.3);
			g.lineTo(-s * 0.1, s * 0.95);
			g.stroke();
			outline(g, body, b, '#f08fb0');
			g.strokeStyle = '#f08fb0';
			g.lineWidth = s * 0.1;
			g.beginPath();
			g.moveTo(s * 0.15, -s * 0.05);
			g.quadraticCurveTo(s * 0.55, -s * 0.5, s * 0.25, -s * 0.8);
			g.stroke();
			g.strokeStyle = '#e07a9a';
			g.lineWidth = s * 0.05;
			g.beginPath();
			g.moveTo(-s * 0.1, s * 0.3);
			g.lineTo(-s * 0.1, s * 0.95);
			g.stroke();
			g.fillStyle = '#1c1c1c';
			g.beginPath();
			g.moveTo(s * 0.32, -s * 0.85);
			g.lineTo(s * 0.5, -s * 0.72);
			g.lineTo(s * 0.32, -s * 0.72);
			g.fill();
			break;
		}
		case 'pine': {
			const tree = () => {
				g.beginPath();
				g.moveTo(0, -s);
				g.lineTo(s * 0.45, -s * 0.35);
				g.lineTo(s * 0.25, -s * 0.35);
				g.lineTo(s * 0.62, s * 0.3);
				g.lineTo(s * 0.12, s * 0.3);
				g.lineTo(s * 0.12, s * 0.7);
				g.lineTo(-s * 0.12, s * 0.7);
				g.lineTo(-s * 0.12, s * 0.3);
				g.lineTo(-s * 0.62, s * 0.3);
				g.lineTo(-s * 0.25, -s * 0.35);
				g.lineTo(-s * 0.45, -s * 0.35);
				g.closePath();
			};
			outline(g, circle(g, 0, 0, s * 0.95), b, '#3c7d8f');
			g.fillStyle = '#204d2b';
			tree();
			g.fill();
			break;
		}
		case 'shred': {
			const banner = () => {
				g.beginPath();
				g.moveTo(-s, -s * 0.3);
				g.lineTo(s, -s * 0.42);
				g.lineTo(s * 0.9, s * 0.05);
				g.lineTo(s, s * 0.4);
				g.lineTo(-s, s * 0.3);
				g.lineTo(-s * 0.9, -s * 0.02);
				g.closePath();
			};
			outline(g, banner, b, '#1f6fb8');
			text(g, 'SHRED', 0, 0, s * 0.42, '#fcfcf6', '#0d2f52');
			break;
		}
		case 'mushroom': {
			const cap = () => {
				g.beginPath();
				g.moveTo(-s * 0.95, s * 0.05);
				g.bezierCurveTo(-s * 0.9, -s, s * 0.9, -s, s * 0.95, s * 0.05);
				g.closePath();
			};
			outline(g, rrect(g, -s * 0.28, -s * 0.05, s * 0.56, s * 0.95, s * 0.2), b, '#f3ead6');
			outline(g, cap, b, '#d23a31');
			g.fillStyle = '#fcfcf6';
			for (const [x, y, r] of [[-0.45, -0.3, 0.16], [0.05, -0.55, 0.14], [0.5, -0.25, 0.15], [0, -0.12, 0.1]]) {
				g.beginPath();
				g.arc(x * s, y * s, r * s, 0, Math.PI * 2);
				g.fill();
			}
			break;
		}
		case 'valley':
			outline(g, () => {
				g.beginPath();
				g.ellipse(0, 0, s, s * 0.62, 0, 0, Math.PI * 2);
			}, b, '#2f6b2b');
			g.fillStyle = '#9fd17a';
			g.beginPath();
			g.moveTo(-s * 0.85, s * 0.25);
			g.lineTo(-s * 0.3, -s * 0.3);
			g.lineTo(0, s * 0.05);
			g.lineTo(s * 0.35, -s * 0.38);
			g.lineTo(s * 0.85, s * 0.25);
			g.closePath();
			g.fill();
			text(g, 'THE VALLEY', 0, s * 0.33, s * 0.2, '#fcfcf6');
			break;
		default:
			outline(g, circle(g, 0, 0, s * 0.9), b, '#888');
	}
}
