// Riding wired into a game, the same way in the skate shop and the skatepark: the board, the rider, the skate camera, the
// sounds, the Ride pin, the leave button (Esc) to step off, and the touch Action button as the ollie button while riding.
// A second player on the same screen (the park's multiplayer) rides with `chase: false` (the camera stays on the
// group) and `own: true` (no leave button or touch Action button: their own put-down key steps off).
//
//   const ride = await setupRiding({ RAPIER, world, scene, park, player, avatar, cam, input, interactions, at, yaw });
//   step(dt):   player.step(dt); ride.step(dt); world.step(); ride.afterWorldStep();
//   render:     player.render(alpha, frameDt); ride.render(alpha, frameDt)   (after cam.render(alpha))
import * as THREE from 'three';
import { LeaveButton } from '@engine/ui/LeaveButton.js';
import { G, groups } from './chassis.js';
import { SkateAudio } from './audio.js';
import { SkateButtons, Skateboard } from './board.js';
import { SkateCamera } from './camera.js';
import { loadBoardModel, makeBoard } from './look.js';
import { Rider } from './rider.js';

// The ollie on the touch Action button: a board popping up.
export const OLLIE_GLYPH = 'M3 15.5c0-.8.7-1.5 1.5-1.5h15c.8 0 1.5.7 1.5 1.5S20.3 17 19.5 17h-15C3.7 17 3 16.3 3 15.5zm3 3.2a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zm8.8 0a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zM12 2l4.5 5.2h-3V12h-3V7.2h-3z';
const WALKER = 0x0008;

/**
 * chase: () => bool, whether the skate camera follows this rider (the park turns it off while several players share
 * the screen); own: a player of their own on a shared screen (no leave button, no touch button, their put-down key).
 */
export async function setupRiding({ RAPIER, world, scene, park, player, avatar, cam, input, at, yaw = 0, boardModel = null, clips = null, chase = () => true, own = false }) {
	// The walker passes through boards and is not ground to the board's probes.
	player.body.collider.setCollisionGroups(groups(WALKER, 0xffff & ~(G.BOARD | G.BOARD_ONLY)));
	const [src, skateClips] = await Promise.all([boardModel ? null : loadBoardModel(), clips ?? Rider.loadClips()]);
	const model = boardModel ?? makeBoard(src);
	scene.add(model);
	const buttons = new SkateButtons(input, { touch: !own });
	const board = new Skateboard({ RAPIER, world, park, at, yaw, buttons });
	const rider = new Rider({ avatar, board, boardModel: model, clips: skateClips });
	const skateCam = new SkateCamera(cam, board);
	const audio = new SkateAudio(board, { listener: () => cam.camera.position });
	const leave = own ? { show() {} } : new LeaveButton({ onLeave: () => api.getOff() });
	const action = own ? null : document.getElementById('action');
	if (action) action.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${OLLIE_GLYPH}"/></svg>`;
	// The close-ups (FpiController) switch the Action button off every frame, after this module switched it on (the game
	// taps its pins instead): on the board it is the ollie button, so while riding it stays on whoever asks.
	if (!own) {
		const setActionAvailable = input.setActionAvailable.bind(input);
		input.setActionAvailable = (on) => setActionAvailable(on || (board.riding && !board.mounting));
	}
	const listeners = new Set();

	const api = {
		board, rider, skateCam, audio, model, leave,
		get riding() {
			return board.riding || !!board.mounting;
		},
		/** The Ride pin's candidate (Interactions). */
		candidate(feet, { reach } = {}) {
			return board.candidate(feet, () => api.getOn(), { reach });
		},
		getOn() {
			board.mount(player);
			rider.attach();
			skateCam.set(chase());
		},
		getOff() {
			if (!board.canDismount) return false;
			board.dismount();
			rider.detach();
			skateCam.set(false);
			return true;
		},
		/** Every board event (ollie, push, land, grindStart, ...), after the sounds have had them. */
		onEvent(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		step(dt) {
			board.step(dt);
		},
		afterWorldStep() {
			board.afterWorldStep();
			for (const e of board.takeEvents()) {
				audio.event(e);
				for (const f of listeners) f(e);
			}
		},
		render(alpha, frameDt) {
			if (board.riding || board.mounting) skateCam.set(chase()); // (a player joined the screen: the camera goes to the group)
			rider.render(alpha, frameDt);
			skateCam.render(alpha, frameDt);
			audio.update(frameDt);
			const showButtons = board.riding && !board.mounting;
			leave.show(showButtons && board.canDismount);
			input.setActionAvailable(showButtons);
		},
	};
	player.modes.push(() => (board.riding || board.mounting ? board.mode : null));
	// A player of their own on a shared screen steps off with their put-down key (the other half of the keyboard's /).
	if (own) {
		addEventListener('keydown', (e) => {
			if (!e.repeat && e.code === input.keys?.drop && !input.muted && board.riding) api.getOff();
		});
	}
	return api;
}

export const _three = THREE;
