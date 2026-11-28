# Physics Driven IK Locomotion

[![Physics Driven IK Locomotion](docs/thumbnail.png)](https://berkyesildurak.com/experiments/ik-locomotion)

Procedural locomotion pushing a physics-driven board, with no animation clips.

A character walks and pushes a board using only inverse kinematics and physics. There are no animation clips.

**Demo:** [Live demo scenes](https://berkyesildurak.com/experiments/ik-locomotion)

## Technical notes

**Libraries:** three.js 0.169, Rapier (rapier3d-compat), glTF-Transform, meshoptimizer, esbuild.

**Techniques**
- Procedural walker driven by inverse kinematics instead of animation clips.
- Rigid-body physics for the board and level, so the character's feet and hands push real objects.
