import * as THREE from 'three';

export let physicsWorld;
export let rigidBodies = [];

let tmpTransform = null; // reutilizado (antes criava um btTransform por corpo por frame e nunca liberava)

export function initPhysics() {
    let collisionConfiguration = new Ammo.btDefaultCollisionConfiguration();
    let dispatcher = new Ammo.btCollisionDispatcher(collisionConfiguration);
    let overlappingPairCache = new Ammo.btDbvtBroadphase();
    let solver = new Ammo.btSequentialImpulseConstraintSolver();

    physicsWorld = new Ammo.btDiscreteDynamicsWorld(
        dispatcher,
        overlappingPairCache,
        solver,
        collisionConfiguration
    );

    physicsWorld.setGravity(new Ammo.btVector3(0, -20, 0));
}

export function createRigidBody(threeObject, physicsShape, mass) {
    threeObject.userData.physicsBody = null;

    const transform = new Ammo.btTransform();
    transform.setIdentity();
    transform.setOrigin(new Ammo.btVector3(threeObject.position.x, threeObject.position.y, threeObject.position.z));

    const quaternion = threeObject.quaternion;
    transform.setRotation(new Ammo.btQuaternion(quaternion.x, quaternion.y, quaternion.z, quaternion.w));

    const motionState = new Ammo.btDefaultMotionState(transform);

    const localInertia = new Ammo.btVector3(0, 0, 0);
    if (mass > 0) {
        physicsShape.calculateLocalInertia(mass, localInertia);
    }

    const rbInfo = new Ammo.btRigidBodyConstructionInfo(mass, motionState, physicsShape, localInertia);
    const body = new Ammo.btRigidBody(rbInfo);

    threeObject.userData.physicsBody = body;

    if (mass > 0) {
        rigidBodies.push(threeObject);
    }

    physicsWorld.addRigidBody(body);
    return body;
}

export function updatePhysics(deltaTime) {
    physicsWorld.stepSimulation(deltaTime, 10);

    for (let i = 0; i < rigidBodies.length; i++) {
        let objThree = rigidBodies[i];
        let objAmmo = objThree.userData.physicsBody;

        if (objAmmo) {
            let ms = objAmmo.getMotionState();
            if (ms) {
                if (!tmpTransform) tmpTransform = new Ammo.btTransform();
                const transform = tmpTransform;
                ms.getWorldTransform(transform);
                let p = transform.getOrigin();
                let q = transform.getRotation();

                objThree.position.set(p.x(), p.y(), p.z());
                objThree.quaternion.set(q.x(), q.y(), q.z(), q.w());
            }
        }
    }
}