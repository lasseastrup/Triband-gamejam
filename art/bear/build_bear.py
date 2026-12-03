"""Builds public/models/bear.glb: the bear, re-rigged to the Sasquatch's skeleton contract, with every skate take.

Run (background Blender, factory settings, nothing else open):

    blender --background --factory-startup --python art/bear/build_bear.py -- \
        <BearGeneric.fbx> <Sasquatch_Rig.fbx> <Sasquatch_Skateboard_Animations.fbx> <out.glb> \
        [--render <dir> --board <Skateboard.fbx>]

See README.md beside this file for the why. In short, all in the Sasquatch's armature space (z up, the rider facing
-y at rest; the glTF exporter turns it into three.js's y up, facing +z, which is the space three's FBXLoader gives the
Sasquatch under upstream's avatar root):
- the bear is scaled by SCALE, its soles put on z = 0, and its 17 bones renamed under a new ground `Root` that also
  carries a `Skateboard` bone, both with the Sasquatch's rest frames;
- every frame of every take: `Root` and `Skateboard` copied exactly; spine, neck, head, arms and feet turned by the
  Sasquatch bone's world-space turn away from its T-pose; the hips placed as near the Sasquatch's as lets the legs keep
  the Sasquatch's knee bend; the legs solved by two-bone IK onto the Sasquatch's ankles (lifted by the difference in
  ankle height, along the foot's up, so the soles meet the deck where the Sasquatch's do), knees on the Sasquatch's
  knee hinge;
- the fakie clips mirror the Sasquatch's pose end to end across the board's middle exactly as upstream's
  scripts/bake-skate.mjs does, then retarget it the same way.
"""
import bpy
import math
import os
import sys
import tempfile
from mathutils import Matrix, Quaternion, Vector

FPS = 30
PREFIX = 'Sasquatch_Skating@'
CLIPS = ['Idle', 'Push_Slow', 'Push_Fast', 'Charge', 'Ollie', 'Airborne', 'Landing_Low', 'Landing_High', 'Kickflip',
	'Fakie_Frontside_180', 'Break_Powerslide', 'Grind_5050', 'Grind_50', 'Grind_Boardslide', 'Grind_Crooked',
	'Grind_Nosegrind', 'Grind_NoseSlide', 'Grind_Smith', 'Grind_TailSlide']
# The fakie set upstream mirrors (bake-skate.mjs MIRRORED).
MIRRORED = ['Idle', 'Push_Slow', 'Push_Fast', 'Charge', 'Ollie', 'Airborne', 'Landing_Low', 'Landing_High', 'Kickflip']
# Uniform scale of the bear (as imported it is 2.145 m tall to the top of its helmet).
SCALE = 0.76
# The legs never straighten past this share of their length (a locked knee reads badly and IK needs the slack).
MAX_EXTENSION = 0.985
# How far below the Sasquatch's sole (or the deck) a paw may reach before it is turned flatter (m).
SOLE_SLACK = 0.003
# The deck counts only while the board is within 30 degrees of level with the Root (not mid flip).
DECK_LEVEL = math.cos(math.radians(30))
# The source bear's bind pose has its head tipped back: its muzzle points about 44 degrees above level, so every take
# copied the Sasquatch's head turn onto a face looking at the sky. The bind pose is re-seated: neck and head pitched
# forward until the muzzle (Head joint to the centre of the A4847D muzzle) points REST_FACE_PITCH degrees above level,
# NECK_SHARE of the turn in the neck, the rest in the head, so the throat bends over two joints instead of folding at one.
REST_FACE_PITCH = -2.0
NECK_SHARE = 0.35
MUZZLE = 'A4847D'

# new name, the bear's bone it comes from, parent, the Sasquatch bone that drives it ('IK': the leg solve)
BONES = [
	('Root', None, None, 'Root'),
	('Skateboard', None, 'Root', 'Skateboard'),
	('Spine_01', 'Root', 'Root', 'Spine_01'),
	('Spine_02', 'Spine01', 'Spine_01', 'Spine_02'),
	('Spine_03', 'Spine02', 'Spine_02', 'Spine_03'),
	('Neck', 'Neck', 'Spine_03', 'Head'),
	('Head', 'Head', 'Neck', 'Head'),
]
for _s in ('L', 'R'):
	BONES += [
		('Shoulder_' + _s, 'UpperArm_' + _s, 'Spine_03', 'Shoulder_' + _s),
		('Elbow_' + _s, 'LowerArm_' + _s, 'Shoulder_' + _s, 'Elbow_' + _s),
		('Hand_' + _s, 'Hand_' + _s, 'Elbow_' + _s, 'Hand_' + _s),
		('Thigh_' + _s, 'UpperLeg_' + _s, 'Spine_01', 'IK'),
		('Shin_' + _s, 'LowerLeg_' + _s, 'Thigh_' + _s, 'IK'),
		('Foot_' + _s, 'Foot_' + _s, 'Shin_' + _s, 'Foot_' + _s),
	]
ORDER = [b[0] for b in BONES]  # parents always come first
PARENT = {b[0]: b[2] for b in BONES}
GROUP_RENAME = {b[1]: b[0] for b in BONES if b[1]}
SAS_BONES = ['Root', 'Skateboard', 'Spine_01', 'Spine_02', 'Spine_03', 'Head'] + [
	n + s for s in ('_L', '_R') for n in ('Shoulder', 'Elbow', 'Hand', 'Thigh', 'Shin', 'Foot')]
# The helmet's shell: the colour the game tints per player (vertex alpha 0).
TINT_MATERIALS = {'00958C', '00625C'}

# The mirror (bake-skate.mjs): MX the body's own left/right, H the half turn about up, MY = H MX end to end.
MX = Matrix.Diagonal((-1, 1, 1))
MY = Matrix.Diagonal((1, -1, 1))


def log(*a):
	print('[bear]', *a, flush=True)


def partner(name):
	if name.endswith('_L'):
		return name[:-2] + '_R'
	if name.endswith('_R'):
		return name[:-2] + '_L'
	return name


def import_fbx(path):
	objs_before, acts_before = set(bpy.data.objects), set(bpy.data.actions)
	bpy.ops.import_scene.fbx(filepath=path, use_anim=True, automatic_bone_orientation=False)
	return [o for o in bpy.data.objects if o not in objs_before], [a for a in bpy.data.actions if a not in acts_before]


def activate(obj, *others):
	bpy.ops.object.mode_set(mode='OBJECT') if bpy.context.object and bpy.context.object.mode != 'OBJECT' else None
	for o in bpy.context.view_layer.objects:
		o.select_set(False)
	for o in (obj,) + others:
		o.select_set(True)
	bpy.context.view_layer.objects.active = obj


def disconnect_bones(arm):
	# A connected bone ignores its location curves; the takes move the leg and arm joints a couple of millimetres
	# (three.js's FBXLoader, the game's reading, plays them), so every bone is cut loose before evaluating.
	activate(arm)
	bpy.ops.object.mode_set(mode='EDIT')
	for eb in arm.data.edit_bones:
		eb.use_connect = False
	bpy.ops.object.mode_set(mode='OBJECT')


def sole_verts(obj, to_arm, names, feet, below):
	"""(rest position, [(bone, weight)]) of the vertices under `below` carried mostly by the bones in `feet`."""
	out = []
	for v in obj.data.vertices:
		co = to_arm @ v.co
		if co.z > below:
			continue
		ws = [(names[g.group], g.weight) for g in v.groups if g.weight > 0]
		total = sum(w for _, w in ws)
		if total <= 0 or sum(w for n, w in ws if n in feet) / total < 0.5:
			continue
		out.append((co, [(n, w / total) for n, w in ws]))
	return out


def sole_height(verts, pose, rest_inv, board):
	"""The lowest of these vertices (linear blend skinned) along the board's up, from the board bone."""
	up = rot(board) @ Vector((0, 0, 1))
	origin = board.translation
	lo = math.inf
	for co, ws in verts:
		p = Vector((0, 0, 0))
		for n, w in ws:
			p += w * (pose[n] @ (rest_inv[n] @ co))
		lo = min(lo, (p - origin).dot(up))
	return lo


def rot(m):
	return m.to_3x3().normalized()


def frame_from(xa, ya):
	"""A rotation whose y is ya and whose x is xa made perpendicular to it."""
	y = ya.normalized()
	x = (xa - y * xa.dot(y)).normalized()
	z = x.cross(y)
	return Matrix((x, y, z)).transposed()


def srgb_to_linear(c):
	return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


# ---- The Sasquatch ---------------------------------------------------------------------------------------------

def read_sasquatch(rig_path, takes_path):
	rig_objs, _ = import_fbx(rig_path)
	rig = next(o for o in rig_objs if o.type == 'ARMATURE')
	rig_mesh = next(o for o in rig_objs if o.type == 'MESH')
	rest = {b.name: b.matrix_local.copy() for b in rig.data.bones}  # armature space, the exact T-pose
	# Ankle height above the sole in the T-pose (the mesh's lowest point is the sole).
	sole = min((rig_mesh.matrix_world @ v.co).z for v in rig_mesh.data.vertices)
	sas = {'rest': rest, 'R0': {n: rot(m) for n, m in rest.items()}, 'ankle': rest['Foot_L'].translation.z - sole,
		'rig': rig, 'rig_mesh': rig_mesh, 'clips': {}, 'actions': {}}
	# The soles: the vertices under the ankles that the foot and toe carry, for the deck test (see keep_soles).
	to_arm = rig.matrix_world.inverted() @ rig_mesh.matrix_world
	names = [g.name for g in rig_mesh.vertex_groups]
	sas['rest_inv'] = {n: m.inverted() for n, m in rest.items()}
	sas['soles'] = {s: sole_verts(rig_mesh, to_arm, names, {'Foot_' + s, 'Toe_' + s}, sole + 0.05) for s in ('L', 'R')}
	take_objs, take_actions = import_fbx(takes_path)
	arm = next(o for o in take_objs if o.type == 'ARMATURE')
	disconnect_bones(arm)
	disconnect_bones(rig)
	arm.animation_data_create()
	scene = bpy.context.scene
	for name in CLIPS:
		act = next(a for a in take_actions if a.name.endswith('|' + PREFIX + name) or a.name == PREFIX + name)
		arm.animation_data.action = act
		if act.slots and arm.animation_data.action_slot is None:
			arm.animation_data.action_slot = act.slots[0]
		start, end = (int(round(v)) for v in act.frame_range)
		frames = []
		for f in range(start, end + 1):
			scene.frame_set(f)
			frames.append({pb.name: pb.matrix.copy() for pb in arm.pose.bones})
		sas['clips'][name] = frames
		sas['actions'][name] = (act, start)
	arm.animation_data.action = None
	for o in take_objs:
		bpy.data.objects.remove(o, do_unlink=True)
	log('sasquatch: %d takes, ankle %.4f above the sole' % (len(sas['clips']), sas['ankle']))
	return sas


def mirror_clip(sas, frames):
	"""bake-skate.mjs's mirror: each bone gets its partner's pose reflected end to end along the board (y -> -y).
	For a body bone the world frame is H MX F(partner) MX S(b); its turn away from the T-pose is then MY D(partner) MX
	(S being the T-pose's own axis swap), which is what is kept here. The board keeps its frame and mirrors its motion,
	the Root stays as it is (both lose any scale, as upstream's JSON does)."""
	R0 = sas['R0']
	b0 = rot(sas['clips']['Idle'][0]['Skateboard'])
	board_swap = (MY @ b0 @ MY).inverted() @ b0
	out = []
	for fr in frames:
		m = {}
		for b in fr:
			src = fr[partner(b)]
			pos = MY @ src.translation
			if b == 'Root':
				r = rot(src)
			elif b == 'Skateboard':
				r = MY @ rot(src) @ MY @ board_swap
			else:
				delta = rot(src) @ R0[partner(b)].inverted()
				r = MY @ delta @ MX @ R0[b]
			mm = r.to_4x4()
			mm.translation = pos
			m[b] = mm
		out.append(m)
	return out


# ---- The bear --------------------------------------------------------------------------------------------------

def build_bear(bear_path, sas):
	objs, _ = import_fbx(bear_path)
	old_arm = next(o for o in objs if o.type == 'ARMATURE')
	body = next(o for o in objs if o.type == 'MESH' and o.name.startswith('Body'))
	helmet = next(o for o in objs if o.type == 'MESH' and o.name.startswith('Helmet'))
	old_rest = {b.name: old_arm.matrix_world @ b.matrix_local for b in old_arm.data.bones}
	old_len = {b.name: b.length for b in old_arm.data.bones}

	# Body and helmet into one mesh in world space, the helmet riding on the head alone.
	for o in (body, helmet):
		mw = o.matrix_world.copy()
		o.parent = None
		o.matrix_world = mw
		for mod in list(o.modifiers):
			o.modifiers.remove(mod)
	vg = helmet.vertex_groups.new(name='Head')
	vg.add(list(range(len(helmet.data.vertices))), 1.0, 'REPLACE')
	activate(body, helmet)
	bpy.ops.object.join()
	bear = body
	bear.name = 'Bear'
	bear.data.name = 'Bear'
	activate(bear)
	bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
	bear.data.transform(Matrix.Scale(SCALE, 4))
	sole = min(v.co.z for v in bear.data.vertices)
	lift = Matrix.Translation((0, 0, -sole))
	bear.data.transform(lift)
	bear.data.update()

	# Flat colours into face-corner colours (hard borders), alpha 0 on the helmet's shell; one white material.
	mesh = bear.data
	cols = []
	for mat in mesh.materials:
		hexname = mat.name[:6]
		rgb = [srgb_to_linear(int(hexname[i:i + 2], 16) / 255.0) for i in (0, 2, 4)]
		cols.append(rgb + [0.0 if hexname in TINT_MATERIALS else 1.0])
	attr = mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'CORNER')
	data = [0.0] * (len(mesh.loops) * 4)
	for poly in mesh.polygons:
		c = cols[poly.material_index]
		for li in poly.loop_indices:
			data[li * 4:li * 4 + 4] = c
	attr.data.foreach_set('color', data)
	mesh.color_attributes.active_color = attr
	mesh.color_attributes.render_color_index = mesh.color_attributes.active_color_index
	muzzle = [v for p in mesh.polygons if mesh.materials[p.material_index].name[:6] == MUZZLE for v in p.vertices]
	mesh.materials.clear()
	mat = bpy.data.materials.new('Bear')
	mat.diffuse_color = (1, 1, 1, 1)
	mat.roughness = 1.0
	mat.metallic = 0.0
	bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if mat.node_tree else None
	if bsdf:
		bsdf.inputs['Base Color'].default_value = (1, 1, 1, 1)
		bsdf.inputs['Roughness'].default_value = 1.0
		bsdf.inputs['Metallic'].default_value = 0.0
	mesh.materials.append(mat)
	for p in mesh.polygons:
		p.material_index = 0
	for uv in list(mesh.uv_layers):
		mesh.uv_layers.remove(uv)

	# The skin: renamed groups, at most four influences, normalised.
	for g in bear.vertex_groups:
		if g.name in GROUP_RENAME:
			g.name = GROUP_RENAME[g.name] + '__new'
	for g in bear.vertex_groups:
		g.name = g.name.replace('__new', '')
	activate(bear)
	bpy.ops.object.vertex_group_clean(group_select_mode='ALL', limit=0.001)
	bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
	bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)

	# The new skeleton.
	arm_data = bpy.data.armatures.new('Bear_Rig')
	arm = bpy.data.objects.new('Bear_Rig', arm_data)
	bpy.context.scene.collection.objects.link(arm)
	activate(arm)
	bpy.ops.object.mode_set(mode='EDIT')
	place = lift @ Matrix.Scale(SCALE, 4)
	for name, src, parent, _ in BONES:
		eb = arm_data.edit_bones.new(name)
		eb.head, eb.tail = (0, 0, 0), (0, 0.1, 0)
		if src:
			m = old_rest[src].to_3x3().normalized().to_4x4()
			m.translation = place @ old_rest[src].translation
			eb.matrix = m
			eb.length = old_len[src] * SCALE
		else:
			sas_bone = sas['rig'].data.bones[name]
			eb.matrix = sas_bone.matrix_local.copy()
			eb.length = sas_bone.length
			eb.use_deform = False
		eb.use_connect = False
		if parent:
			eb.parent = arm_data.edit_bones[parent]
	bpy.ops.object.mode_set(mode='OBJECT')
	bear.parent = arm
	mod = bear.modifiers.new('Armature', 'ARMATURE')
	mod.object = arm
	bpy.data.objects.remove(old_arm, do_unlink=True)
	arm.name = arm_data.name = 'Bear_Rig'  # the imported rig had the name; it is the glTF node above Root
	neck_z = arm_data.bones['Neck'].head_local.z
	reseat_head(arm, bear, sorted({i for i in muzzle if bear.data.vertices[i].co.z > neck_z}))
	height = max(v.co.z for v in bear.data.vertices)
	log('bear: scale %.3f, %.3f m tall, %d verts' % (SCALE, height, len(bear.data.vertices)))
	return arm, bear, height


def muzzle_pitch(arm, bear, muzzle):
	"""Degrees above level of the Head joint to the muzzle's centre (the bear faces -y here)."""
	c = sum((bear.data.vertices[i].co for i in muzzle), Vector()) / len(muzzle)
	d = c - arm.data.bones['Head'].head_local
	return math.degrees(math.atan2(d.z, -d.y))


def reseat_head(arm, bear, muzzle):
	"""Pitches neck and head forward in the bind pose (posed, the mesh baked in that pose, the pose made the rest)."""
	before = muzzle_pitch(arm, bear, muzzle)
	total = math.radians(before - REST_FACE_PITCH)
	bones = arm.data.bones
	neck_j, head_j = bones['Neck'].head_local.copy(), bones['Head'].head_local.copy()

	def about(p, angle):  # a turn about the lateral (x) axis through p; positive tips the front (-y) down
		return Matrix.Translation(p) @ Matrix.Rotation(angle, 4, 'X') @ Matrix.Translation(-p)
	neck_m = about(neck_j, total * NECK_SHARE)
	head_m = neck_m @ about(head_j, total * (1 - NECK_SHARE))
	activate(arm)
	bpy.ops.object.mode_set(mode='POSE')
	arm.pose.bones['Neck'].matrix = neck_m @ bones['Neck'].matrix_local
	bpy.context.view_layer.update()
	arm.pose.bones['Head'].matrix = head_m @ bones['Head'].matrix_local
	bpy.context.view_layer.update()
	bpy.ops.object.mode_set(mode='OBJECT')
	activate(bear)
	bpy.ops.object.modifier_apply(modifier=bear.modifiers[0].name)
	activate(arm)
	bpy.ops.object.mode_set(mode='POSE')
	bpy.ops.pose.armature_apply(selected=False)
	bpy.ops.object.mode_set(mode='OBJECT')
	mod = bear.modifiers.new('Armature', 'ARMATURE')
	mod.object = arm
	log('head re-seated: muzzle %.1f deg above level, now %.1f (neck %.1f deg, head %.1f deg)' % (
		before, muzzle_pitch(arm, bear, muzzle), math.degrees(total) * NECK_SHARE, math.degrees(total) * (1 - NECK_SHARE)))


# ---- Retargeting -----------------------------------------------------------------------------------------------

def retarget(sas, arm, bear_soles, frames):
	"""World (armature-space) matrices of every bear bone, frame by frame."""
	rest = {b.name: b.matrix_local.copy() for b in arm.data.bones}
	rest_inv = {n: m.inverted() for n, m in rest.items()}
	T = {n: rot(m) for n, m in rest.items()}
	h0 = {n: m.translation.copy() for n, m in rest.items()}
	R0 = sas['R0']
	ankle_lift = h0['Foot_L'].z - sas['ankle']  # bear ankle height above its sole minus the Sasquatch's
	X = Vector((1, 0, 0))
	legs = {}
	for s in ('L', 'R'):
		l1 = (h0['Shin_' + s] - h0['Thigh_' + s]).length
		l2 = (h0['Foot_' + s] - h0['Shin_' + s]).length
		legs[s] = (l1, l2, (h0['Shin_' + s] - h0['Thigh_' + s]).normalized(), (h0['Foot_' + s] - h0['Shin_' + s]).normalized())
	stats = {'pelvis_shift': 0.0, 'paws_turned': 0, 'paw_turn_deg': 0.0, 'ankles_raised': 0, 'ankle_raise': 0.0}
	board_z = Vector((0, 0, 1))

	def solve(F, D, raised):
		W = {'Root': F['Root'].copy(), 'Skateboard': F['Skateboard'].copy()}
		board_up = rot(F['Skateboard']) @ board_z

		def turned(name, sas_name):
			return D[sas_name] @ T[name]

		def fk(child, parent):
			return (W[parent] @ rest[parent].inverted()) @ h0[child]

		# Pelvis: the Sasquatch's turn; position solved so each leg keeps the Sasquatch's extension.
		rp = turned('Spine_01', 'Spine_01')
		off = {s: D['Spine_01'] @ (h0['Thigh_' + s] - h0['Spine_01']) for s in ('L', 'R')}
		target, want = {}, {}
		for s in ('L', 'R'):
			ankle = F['Foot_' + s].translation + D['Foot_' + s] @ Vector((0, 0, ankle_lift)) + board_up * raised[s]
			hip_s, knee_s = F['Thigh_' + s].translation, F['Shin_' + s].translation
			ext = (ankle - hip_s).length / ((knee_s - hip_s).length + (F['Foot_' + s].translation - knee_s).length)
			l1, l2 = legs[s][0], legs[s][1]
			target[s] = ankle
			want[s] = max(abs(l1 - l2) * 1.05, min(ext, MAX_EXTENSION) * (l1 + l2))
		mid_s = (F['Thigh_L'].translation + F['Thigh_R'].translation) / 2
		x0 = mid_s - (off['L'] + off['R']) / 2
		x = x0.copy()
		for _ in range(40):
			# Minimum-norm Newton steps onto {|x + off_s - ankle_s| = want_s}: the reachable hips nearest the start.
			rows, res = [], []
			for s in ('L', 'R'):
				v = x + off[s] - target[s]
				rows.append(v.normalized())
				res.append(v.length - want[s])
			if max(abs(r) for r in res) < 1e-7:
				break
			a, b = rows
			g = Matrix(((a.dot(a) + 1e-9, a.dot(b)), (b.dot(a), b.dot(b) + 1e-9)))
			lam = g.inverted() @ Vector(res)
			x -= a * lam[0] + b * lam[1]
		W['Spine_01'] = rp.to_4x4()
		W['Spine_01'].translation = x
		for name, sas_name in (('Spine_02', 'Spine_02'), ('Spine_03', 'Spine_03'), ('Neck', 'Head'), ('Head', 'Head')):
			W[name] = turned(name, sas_name).to_4x4()
			W[name].translation = fk(name, PARENT[name])
		for s in ('L', 'R'):
			for name, sas_name in (('Shoulder_', 'Shoulder_'), ('Elbow_', 'Elbow_'), ('Hand_', 'Hand_')):
				n = name + s
				W[n] = turned(n, sas_name + s).to_4x4()
				W[n].translation = fk(n, PARENT[n])
			# The leg: two-bone IK, the knee on the Sasquatch's knee hinge.
			l1, l2, r1, r2 = legs[s]
			hip = fk('Thigh_' + s, 'Spine_01')
			ankle = target[s]
			v = ankle - hip
			d = min(max(v.length, abs(l1 - l2) + 1e-6), (l1 + l2) * (1 - 1e-6))
			u = v.normalized()
			hinge = D['Shin_' + s] @ X
			bend = u.cross(hinge)
			if bend.length < 1e-6:
				bend = D['Thigh_' + s] @ Vector((0, -1, 0))
			bend = (bend - u * bend.dot(u)).normalized()
			along = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
			knee = hip + u * along + bend * math.sqrt(max(0.0, l1 * l1 - along * along))
			t1 = (knee - hip).normalized()
			t2 = (ankle - knee).normalized()
			W['Thigh_' + s] = (frame_from(hinge, t1) @ frame_from(X, r1).inverted() @ T['Thigh_' + s]).to_4x4()
			W['Thigh_' + s].translation = hip
			W['Shin_' + s] = (frame_from(hinge, t2) @ frame_from(X, r2).inverted() @ T['Shin_' + s]).to_4x4()
			W['Shin_' + s].translation = knee
			W['Foot_' + s] = turned('Foot_' + s, 'Foot_' + s).to_4x4()
			W['Foot_' + s].translation = knee + t2 * l2
		paws = {s: keep_sole(sas, bear_soles, rest_inv, F, W, D, s) for s in ('L', 'R')}
		return W, paws, (x - x0).length

	out = []
	for F in frames:
		D = {b: rot(F[b]) @ R0[b].inverted() for b in SAS_BONES}
		raised = {'L': 0.0, 'R': 0.0}
		for _ in range(4):
			# A paw that turned flat still short of the floor: its ankle goes up the board's normal by the rest.
			W, paws, shift = solve(F, D, raised)
			if all(short <= 0 for short, _ in paws.values()):
				break
			for s, (short, _) in paws.items():
				raised[s] += max(0.0, short) + 1e-4
		stats['pelvis_shift'] = max(stats['pelvis_shift'], shift)
		for s, (_, deg) in paws.items():
			stats['paws_turned'] += deg > 0
			stats['paw_turn_deg'] = max(stats['paw_turn_deg'], deg)
			stats['ankles_raised'] += raised[s] > 0
			stats['ankle_raise'] = max(stats['ankle_raise'], raised[s])
		out.append(W)
	return out, stats


def keep_sole(sas, bear_soles, rest_inv, F, W, D, s):
	"""The bear's paw is not the Sasquatch's foot: tipped as far (a pop, a flick) its toe or heel can go lower. Where
	the bear's sole would end up below the Sasquatch's (or, on the board, below the deck), the paw is turned flatter
	toward the board about the ankle, just enough. Not while the board is turned over (mid flip), when there is no
	deck under the feet to keep to. Returns how far short the flat paw still is (> 0: the ankle must go up) and the
	turn in degrees."""
	board = W['Skateboard']
	board_up = rot(board) @ Vector((0, 0, 1))
	if board_up.dot(rot(W['Root']) @ Vector((0, 0, 1))) < DECK_LEVEL:
		return 0.0, 0.0
	h_s = sole_height(sas['soles'][s], F, sas['rest_inv'], board)
	# On the deck (the Sasquatch's sole within 2 cm of it, or above): never below the deck, even where the
	# Sasquatch's own foot sinks in a little. Off it (a pushing foot on the ground): never below the Sasquatch's.
	floor = (sas['deck'] if h_s >= sas['deck'] - 0.02 else h_s) - SOLE_SLACK
	foot = 'Foot_' + s
	if sole_height(bear_soles[s], W, rest_inv, board) >= floor:
		return 0.0, 0.0
	at = W[foot].translation.copy()
	start = rot(W[foot])
	turn = (D[foot] @ Vector((0, 0, 1))).rotation_difference(rot(board) @ Vector((0, 0, 1)))

	def set_k(k):
		W[foot] = (Quaternion().slerp(turn, k).to_matrix() @ start).to_4x4()
		W[foot].translation = at
		return sole_height(bear_soles[s], W, rest_inv, board)
	flat = set_k(1.0)
	if flat < floor:
		return floor - flat, math.degrees(turn.angle)
	lo, hi = 0.0, 1.0
	for _ in range(14):
		mid = (lo + hi) / 2
		if set_k(mid) >= floor:
			hi = mid
		else:
			lo = mid
	set_k(hi)
	return 0.0, math.degrees(turn.angle) * hi


def write_action(arm, name, worlds):
	"""One action per clip, a key on every frame (from 0), in an NLA track of the same name."""
	rest = {b.name: b.matrix_local.copy() for b in arm.data.bones}
	act = bpy.data.actions.new(name)
	ad = arm.animation_data or arm.animation_data_create()
	ad.action = act
	chans = {}
	for b in ORDER:
		pb = arm.pose.bones[b]
		pb.rotation_mode = 'QUATERNION'
		for path, n in (('location', 3), ('rotation_quaternion', 4), ('scale', 3)):
			for i in range(n):
				chans[(b, path, i)] = []
	prevq = {}
	for f, W in enumerate(worlds):
		for b in ORDER:
			p = PARENT[b]
			if p:
				basis = (rest[p].inverted() @ rest[b]).inverted() @ W[p].inverted() @ W[b]
			else:
				basis = rest[b].inverted() @ W[b]
			loc, q, sc = basis.decompose()
			if b in prevq and prevq[b].dot(q) < 0:
				q.negate()
			prevq[b] = q
			for i in range(3):
				chans[(b, 'location', i)] += [f, loc[i]]
				chans[(b, 'scale', i)] += [f, sc[i]]
			for i in range(4):
				chans[(b, 'rotation_quaternion', i)] += [f, q[i]]
	for (b, path, i), co in chans.items():
		fc = act.fcurve_ensure_for_datablock(arm, 'pose.bones["%s"].%s' % (b, path), index=i, group_name=b)
		fc.keyframe_points.add(len(co) // 2)
		fc.keyframe_points.foreach_set('co', co)
		for kp in fc.keyframe_points:
			kp.interpolation = 'LINEAR'
		fc.update()
	ad.action = None
	track = ad.nla_tracks.new()
	track.name = name
	strip = track.strips.new(name, 0, act)
	if hasattr(strip, 'action_slot') and act.slots:
		strip.action_slot = act.slots[0]
	return act


# ---- Contact sheets ---------------------------------------------------------------------------------------------

def render_sheets(out_dir, board_path, sas, arm, bear, clips_bear, bear_actions):
	import numpy as np
	os.makedirs(out_dir, exist_ok=True)
	scene = bpy.context.scene
	board_objs, _ = import_fbx(board_path)
	board_root = bpy.data.objects.new('BoardRoot', None)
	scene.collection.objects.link(board_root)
	for o in board_objs:
		if o.parent is None:
			mw = o.matrix_world.copy()
			o.parent = board_root
			o.matrix_world = mw
	rig, rig_mesh = sas['rig'], sas['rig_mesh']
	rig.animation_data_create()
	rig.matrix_world = Matrix.Identity(4)  # the Sasquatch in its armature space, beside nothing: the bear's space

	def pick(name, key):
		frames = sas['clips'][name]
		vals = [key(fr) for fr in frames]
		return vals.index(min(vals))
	shots = [
		('Idle', 0, 'Idle'),
		('Push_Slow', int(round(0.655 * (len(sas['clips']['Push_Slow']) - 1))), 'Push_Slow push'),
		('Charge', pick('Charge', lambda fr: fr['Spine_01'].translation.z), 'Charge deepest'),
		('Ollie', pick('Ollie', lambda fr: -fr['Skateboard'].translation.z), 'Ollie peak'),
		('Airborne', (len(sas['clips']['Airborne']) - 1) // 2, 'Airborne'),
		('Landing_High', pick('Landing_High', lambda fr: fr['Spine_01'].translation.z), 'Landing_High deepest'),
		('Grind_5050', 0, 'Grind_5050'),
		('Grind_Boardslide', 0, 'Grind_Boardslide'),
		('Idle_Mirror', 0, 'Idle_Mirror'),
	]
	cam_data = bpy.data.cameras.new('Cam')
	cam_data.type = 'ORTHO'
	cam_data.ortho_scale = 2.3
	cam = bpy.data.objects.new('Cam', cam_data)
	scene.collection.objects.link(cam)
	scene.camera = cam
	scene.render.engine = 'BLENDER_WORKBENCH'
	scene.render.resolution_x, scene.render.resolution_y = 200, 250
	scene.render.resolution_percentage = 100
	scene.render.image_settings.file_format = 'PNG'
	scene.render.image_settings.color_mode = 'RGB'
	scene.render.film_transparent = False
	scene.view_settings.view_transform = 'Standard'
	shading = scene.display.shading
	shading.light = 'STUDIO'
	shading.show_cavity = False
	shading.show_object_outline = True
	shading.background_type = 'VIEWPORT' if hasattr(shading, 'background_type') else shading.background_type
	world = bpy.data.worlds.new('W') if not scene.world else scene.world
	scene.world = world
	world.color = (0.8, 0.82, 0.85)
	label = bpy.data.objects.new('Label', bpy.data.curves.new('Label', 'FONT'))
	scene.collection.objects.link(label)
	label.data.size = 0.085
	label.data.align_x = 'CENTER'
	lab_mat = bpy.data.materials.new('LabelMat')
	lab_mat.diffuse_color = (0.02, 0.02, 0.02, 1)
	label.data.materials.append(lab_mat)
	tmp = tempfile.mkdtemp(prefix='bearsheet')
	views = {'profile': Vector((-1.0, -0.2, 0.15)), 'face_on': Vector((-0.12, -1.0, 0.12))}
	b0 = sas['clips']['Idle'][0]['Skateboard']
	sheets = []
	for view, vdir in views.items():
		cells = []
		for clip, f, text in shots:
			base = clip.replace('_Mirror', '')
			mirror = clip.endswith('_Mirror')
			fr = sas['clips'][base][f]
			for who in ('bear', 'sas'):
				bear.hide_render = who != 'bear'
				rig_mesh.hide_render = who != 'sas'
				if who == 'bear':
					arm.animation_data.action = bear_actions[clip]
					if bear_actions[clip].slots:
						arm.animation_data.action_slot = bear_actions[clip].slots[0]
					scene.frame_set(f)
					wsb = clips_bear[clip][f]['Skateboard']
					board_root.matrix_world = wsb @ clips_bear['Idle'][0]['Skateboard'].inverted()
					shading.color_type = 'VERTEX'
				else:
					act, start = sas['actions'][base]
					rig.animation_data.action = act
					if act.slots:
						rig.animation_data.action_slot = act.slots[0]
					rig.matrix_world = MY.to_4x4() if mirror else Matrix.Identity(4)
					scene.frame_set(start + f)
					delta = fr['Skateboard'] @ b0.inverted()
					board_root.matrix_world = (MY.to_4x4() @ delta @ MY.to_4x4()) if mirror else delta
					shading.color_type = 'MATERIAL'
				target = Vector((0, 0, 0.8))
				cam.location = target + vdir.normalized() * 6
				cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()
				label.location = target + Vector((0, 0, 1.05))
				label.rotation_euler = cam.rotation_euler
				label.data.body = '%s  %s' % ('bear' if who == 'bear' else 'sasquatch', text)
				path = os.path.join(tmp, '%s_%s_%s.png' % (view, clip, who))
				scene.render.filepath = path
				bpy.ops.render.render(write_still=True)
				cells.append(path)
		sheets.append((view, cells))
	rig.matrix_world = Matrix.Identity(4)
	written = []
	for view, cells in sheets:
		w, h = scene.render.resolution_x, scene.render.resolution_y
		cols, rows = 6, 3
		sheet = np.ones((rows * h, cols * w, 4), dtype=np.float32)
		for i, path in enumerate(cells):
			img = bpy.data.images.load(path)
			px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
			r, c = divmod(i, cols)
			sheet[(rows - 1 - r) * h:(rows - r) * h, c * w:(c + 1) * w] = px
			bpy.data.images.remove(img)
		out = bpy.data.images.new('sheet_' + view, cols * w, rows * h, alpha=False)
		out.pixels.foreach_set(sheet.ravel())
		out.filepath_raw = os.path.join(out_dir, 'contact_%s.png' % view)
		out.file_format = 'PNG'
		scene.render.image_settings.compression = 100
		out.save_render(out.filepath_raw, scene=scene)
		written.append(out.filepath_raw)
	for o in board_objs + [board_root, cam, label]:
		bpy.data.objects.remove(o, do_unlink=True)
	log('renders:', ', '.join(written))


# ---- Main -------------------------------------------------------------------------------------------------------

def main():
	argv = sys.argv[sys.argv.index('--') + 1:]
	bear_path, rig_path, takes_path, out_path = argv[:4]
	opts = dict(zip(argv[4::2], argv[5::2]))
	bpy.ops.wm.read_factory_settings(use_empty=True)
	scene = bpy.context.scene
	scene.render.fps, scene.render.fps_base = FPS, 1.0
	sas = read_sasquatch(rig_path, takes_path)
	arm, bear, height = build_bear(bear_path, sas)
	# The deck: the Sasquatch's soles in Idle, along the board's up from the board bone.
	idle = sas['clips']['Idle'][0]
	sas['deck'] = min(sole_height(sas['soles'][s], idle, sas['rest_inv'], idle['Skateboard']) for s in ('L', 'R'))
	ankle_z = arm.data.bones['Foot_L'].head_local.z
	names = [g.name for g in bear.vertex_groups]
	bear_soles = {s: sole_verts(bear, Matrix.Identity(4), names, {'Foot_' + s}, ankle_z * 0.6) for s in ('L', 'R')}
	log('deck %.4f m above the board bone; sole vertices: Sasquatch %d/%d, bear %d/%d' % (sas['deck'],
		len(sas['soles']['L']), len(sas['soles']['R']), len(bear_soles['L']), len(bear_soles['R'])))
	sources = {n: sas['clips'][n] for n in CLIPS}
	for n in MIRRORED:
		sources[n + '_Mirror'] = mirror_clip(sas, sas['clips'][n])
	worlds, actions = {}, {}
	for name, frames in sources.items():
		worlds[name], stats = retarget(sas, arm, bear_soles, frames)
		actions[name] = write_action(arm, name, worlds[name])
		log('%-20s %3d frames  %.4f s  hips moved up to %.3f m; paws turned flatter %d times (up to %.1f deg), ankles raised %d times (up to %.1f cm)' % (
			name, len(frames), (len(frames) - 1) / FPS, stats['pelvis_shift'], stats['paws_turned'], stats['paw_turn_deg'], stats['ankles_raised'], stats['ankle_raise'] * 100))
	if '--render' in opts and '--board' in opts:
		render_sheets(opts['--render'], opts['--board'], sas, arm, bear, worlds, actions)
	arm.animation_data.action = None
	# Only the bear goes out.
	for o in list(bpy.data.objects):
		if o not in (arm, bear):
			bpy.data.objects.remove(o, do_unlink=True)
	for a in list(bpy.data.actions):
		if a not in actions.values():
			bpy.data.actions.remove(a)
	# Each FBX import sets the scene's frame rate to its file's (the bear's is 24): the exporter times keys by it.
	scene.render.fps, scene.render.fps_base = FPS, 1.0
	scene.frame_set(0)
	activate(arm, bear)
	os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
	bpy.ops.export_scene.gltf(
		filepath=out_path, export_format='GLB', use_selection=True, export_yup=True, export_apply=False,
		export_texcoords=False, export_normals=True, export_tangents=False, export_materials='EXPORT',
		export_image_format='NONE', export_vertex_color='ACTIVE', export_all_vertex_colors=False,
		export_skins=True, export_influence_nb=4, export_all_influences=False, export_def_bones=False,
		export_rest_position_armature=True, export_morph=False, export_animations=True,
		export_animation_mode='NLA_TRACKS', export_force_sampling=True, export_frame_step=1,
		export_optimize_animation_size=False, export_anim_slide_to_zero=True, export_anim_single_armature=True,
		export_bake_animation=False, export_extras=False, export_cameras=False, export_lights=False)
	log('wrote %s (%d KB), bear %.3f m tall at scale %.3f' % (out_path, os.path.getsize(out_path) // 1024, height, SCALE))


main()
