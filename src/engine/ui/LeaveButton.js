// The leave button (docs/Interaction-UI.md, "Leave button"): the game's big white round button in the bottom-right
// corner with the door-and-arrow glyph, shown while you are in a mode you got into from the pin (on a bike, in a car).
// Tapped, or Esc on a keyboard, it calls `onLeave`. One per page; the game says when it shows.
//
//   const leave = new LeaveButton({ onLeave: () => bike.getOff() });   leave.show(riding)   (every frame is fine)
export const LEAVE_GLYPH = 'M4 3h9v2.5H6.5v13H13V21H4zM14.2 7.4l1.8-1.8 6.4 6.4-6.4 6.4-1.8-1.8 3.3-3.3H9v-2.6h8.5z';

export class LeaveButton {
	constructor({ onLeave, key = 'Escape', el = document.getElementById('leave-btn') }) {
		this.onLeave = onLeave;
		if (!el) {
			el = document.createElement('button');
			el.id = 'leave-btn';
			el.className = 'round-btn';
			el.dataset.ui = '';
			el.setAttribute('aria-label', 'Leave');
			el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${LEAVE_GLYPH}"/></svg>`;
			document.body.appendChild(el);
		}
		this.el = el;
		el.hidden = true;
		el.addEventListener('pointerdown', (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.onLeave?.();
		});
		addEventListener('keydown', (e) => {
			if (e.code !== key || e.repeat || el.hidden) return;
			e.preventDefault();
			this.onLeave?.();
		});
	}

	get shown() {
		return !this.el.hidden;
	}

	show(on) {
		if (this.el.hidden === !on) return;
		this.el.hidden = !on;
		if (on) {
			// Pop in like the pin (the .pop animation in ui.css).
			this.el.classList.remove('pop');
			void this.el.offsetWidth;
			this.el.classList.add('pop');
		}
	}
}
