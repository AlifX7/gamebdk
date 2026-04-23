import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import * as CANNON from 'cannon-es';

// UI Elements
const uiLoader = document.getElementById('loader');
const progressEl = document.getElementById('progress');
const uiInstructions = document.getElementById('instructions');
const startBtn = document.getElementById('start-btn');
const crosshair = document.getElementById('crosshair');

// ==========================================
// 1. ENGINE & PHYSICS SETUP
// ==========================================
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87CEEB); // Sky blue
scene.fog = new THREE.Fog(0x87CEEB, 50, 400);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const world = new CANNON.World({
    gravity: new CANNON.Vec3(0, -20, 0), // Heavier gravity for snappy feel
});
const physicsMaterial = new CANNON.Material("groundMaterial");
const physicsContactMaterial = new CANNON.ContactMaterial(physicsMaterial, physicsMaterial, {
    friction: 0.1,
    restitution: 0.0
});
world.addContactMaterial(physicsContactMaterial);

// Lighting
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffee, 1.5);
dirLight.position.set(100, 200, 50);
dirLight.castShadow = true;
dirLight.shadow.mapSize.width = 2048;
dirLight.shadow.mapSize.height = 2048;
dirLight.shadow.camera.left = -200;
dirLight.shadow.camera.right = 200;
dirLight.shadow.camera.top = 200;
dirLight.shadow.camera.bottom = -200;
dirLight.shadow.camera.far = 500;
scene.add(dirLight);

// Setup Ground
const groundMat = new THREE.MeshStandardMaterial({ color: 0x4B5320, roughness: 0.8 }); // Olive drab green
const groundGeo = new THREE.PlaneGeometry(2000, 2000);
const groundMesh = new THREE.Mesh(groundGeo, groundMat);
groundMesh.rotation.x = -Math.PI / 2;
groundMesh.receiveShadow = true;
scene.add(groundMesh);

const groundBody = new CANNON.Body({
    type: CANNON.Body.STATIC,
    shape: new CANNON.Plane(),
    material: physicsMaterial
});
groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
world.addBody(groundBody);


// ==========================================
// 2. MAP DATA (OSM -> BADIADKA)
// ==========================================
const BADIADKA_CenterLat = 12.5855;
const BADIADKA_CenterLon = 75.0531;
// Bounding box size (degrees) approx 1km wide
const S = BADIADKA_CenterLat - 0.005;
const W = BADIADKA_CenterLon - 0.005;
const N = BADIADKA_CenterLat + 0.005;
const E = BADIADKA_CenterLon + 0.005;

// Coordinate transformation (Lat/Lon to Meters X/Z)
// 1 degree lat is ~111km. 1 degree lon at lat 12.58 is ~111km * cos(lat)
const R = 6378137; // Earth radius in meters
const cosLat = Math.cos(BADIADKA_CenterLat * Math.PI / 180);

function lonToX(lon) { return (lon - BADIADKA_CenterLon) * (Math.PI / 180) * R * cosLat; }
function latToZ(lat) { return -(lat - BADIADKA_CenterLat) * (Math.PI / 180) * R; }

async function fetchAndBuildMap() {
    progressEl.style.width = '20%';
    const query = `
        [out:json];
        (
            way["building"](${S},${W},${N},${E});
            way["highway"](${S},${W},${N},${E});
        );
        out body;
        >;
        out skel qt;
    `;
    
    try {
        const url = "https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(query);
        const response = await fetch(url);
        progressEl.style.width = '60%';
        if (!response.ok) throw new Error("Failed to fetch map data");
        
        const data = await response.json();
        const nodes = {};
        data.elements.forEach(el => {
            if (el.type === 'node') {
                nodes[el.id] = { x: lonToX(el.lon), z: latToZ(el.lat) };
            }
        });

        progressEl.style.width = '80%';
        const buildingMaterial = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.9 });
        const roadMaterial = new THREE.MeshStandardMaterial({ color: 0x333333 });

        data.elements.forEach(el => {
            if (el.type === 'way') {
                if (el.tags && el.tags.building) {
                    // Create Building Mesh & Collision
                    const shape = new THREE.Shape();
                    // Extrude height based on tag or random (1 to 3 floors roughly)
                    const levels = el.tags['building:levels'] ? parseInt(el.tags['building:levels']) : Math.floor(Math.random() * 3) + 1;
                    const height = levels * 4;

                    el.nodes.forEach((nodeId, i) => {
                        const pt = nodes[nodeId];
                        if(!pt) return;
                        if (i === 0) shape.moveTo(pt.x, pt.z);
                        else shape.lineTo(pt.x, pt.z);
                    });

                    const extrudeSettings = { depth: height, bevelEnabled: false };
                    const geometry = new THREE.ExtrudeGeometry(shape, extrudeSettings);
                    // Rotate to stand flat
                    geometry.rotateX(Math.PI / 2);
                    geometry.translate(0, height, 0);

                    const mesh = new THREE.Mesh(geometry, buildingMaterial);
                    mesh.castShadow = true;
                    mesh.receiveShadow = true;
                    scene.add(mesh);

                    // Simplistic collision (AABB) since Cannon doesn't easily support generic trimesh for dynamic collisions and it's heavy
                    // Here we'll just add a block based on the bounding box of the building
                    geometry.computeBoundingBox();
                    const bbox = geometry.boundingBox;
                    const bWidth = (bbox.max.x - bbox.min.x) / 2;
                    const bHeight = height / 2;
                    const bDepth = (bbox.max.z - bbox.min.z) / 2;
                    const cx = bbox.min.x + bWidth;
                    const cy = bHeight;
                    const cz = bbox.min.z + bDepth;

                    // Only add physics if valid dimensions
                    if(bWidth > 0 && bDepth > 0) {
                        const boxShape = new CANNON.Box(new CANNON.Vec3(bWidth, bHeight, bDepth));
                        const boxBody = new CANNON.Body({ mass: 0, material: physicsMaterial });
                        boxBody.addShape(boxShape);
                        boxBody.position.set(cx, cy, cz);
                        world.addBody(boxBody);
                    }

                } else if (el.tags && el.tags.highway) {
                    // Create Roads (Simplistic thick line representation)
                    const points = [];
                    el.nodes.forEach(nodeId => {
                        const pt = nodes[nodeId];
                        if (pt) points.push(new THREE.Vector3(pt.x, 0.1, pt.z)); // Slightly above ground
                    });
                    if (points.length > 1) {
                        const path = new THREE.CatmullRomCurve3(points);
                        const roadGeo = new THREE.TubeGeometry(path, 20, 3, 8, false); // 3m wide roads
                        const roadMesh = new THREE.Mesh(roadGeo, roadMaterial);
                        roadMesh.receiveShadow = true;
                        scene.add(roadMesh);
                    }
                }
            }
        });

        progressEl.style.width = '100%';
        setTimeout(() => {
            uiLoader.style.opacity = '0';
            setTimeout(() => {
                uiLoader.style.display = 'none';
                uiInstructions.style.display = 'flex';
            }, 1000);
        }, 500);

    } catch (e) {
        document.querySelector('.subtitle').innerText = "Failed to load map data. Using empty world.";
        console.error(e);
        setTimeout(() => { uiLoader.style.display = 'none'; uiInstructions.style.display = 'flex'; }, 2000);
    }
}

// ==========================================
// 3. PLAYER CONTROLLER (First Person Physics)
// ==========================================
const physicsCharacter = new CANNON.Body({
    mass: 70, // kg
    material: physicsMaterial,
    shape: new CANNON.Sphere(1.2), // Player physical shape
    linearDamping: 0.9,
    fixedRotation: true
});
physicsCharacter.position.set(0, 10, 0); // Start high and drop in
world.addBody(physicsCharacter);

let controls;
const isDesktop = !('ontouchstart' in window) && navigator.maxTouchPoints === 0;

scene.add(camera);

const keys = { w: false, a: false, s: false, d: false, space: false, shift: false };
let touchMoveData = { x: 0, y: 0 };
let touchLookData = { x: 0, y: 0 };
let mobileYaw = 0;
let mobilePitch = 0;
let isStarted = false;

if (isDesktop) {
    controls = new PointerLockControls(camera, document.body);
    startBtn.addEventListener('click', () => controls.lock());
    controls.addEventListener('lock', () => {
        uiInstructions.style.display = 'none';
        crosshair.style.display = 'block';
        isStarted = true;
    });
    controls.addEventListener('unlock', () => {
        uiInstructions.style.display = 'flex';
        crosshair.style.display = 'none';
        isStarted = false;
    });

    document.addEventListener('keydown', (e) => {
        if(e.code === 'KeyW') keys.w = true;
        if(e.code === 'KeyA') keys.a = true;
        if(e.code === 'KeyS') keys.s = true;
        if(e.code === 'KeyD') keys.d = true;
        if(e.code === 'Space') {
            if(canJump) physicsCharacter.velocity.y = 10;
            canJump = false;
        }
        if(e.code === 'ShiftLeft') keys.shift = true;
    });
    document.addEventListener('keyup', (e) => {
        if(e.code === 'KeyW') keys.w = false;
        if(e.code === 'KeyA') keys.a = false;
        if(e.code === 'KeyS') keys.s = false;
        if(e.code === 'KeyD') keys.d = false;
        if(e.code === 'ShiftLeft') keys.shift = false;
    });
} else {
    // Mobile Initialization
    startBtn.addEventListener('click', () => {
        uiInstructions.style.display = 'none';
        document.getElementById('mobile-controls').style.display = 'flex';
        isStarted = true;

        if (window.nipplejs) {
            const joystickLeft = nipplejs.create({
                zone: document.getElementById('joystick-left'),
                mode: 'static',
                position: { left: '50%', bottom: '20%' },
                color: 'white'
            });
            const joystickRight = nipplejs.create({
                zone: document.getElementById('joystick-right'),
                mode: 'static',
                position: { right: '50%', bottom: '20%' },
                color: 'orange'
            });

            joystickLeft.on('move', (evt, data) => { touchMoveData = data.vector; });
            joystickLeft.on('end', () => { touchMoveData = {x: 0, y: 0}; });

            joystickRight.on('move', (evt, data) => { touchLookData = data.vector; });
            joystickRight.on('end', () => { touchLookData = {x: 0, y: 0}; });
        }
    });
}

let canJump = false;
physicsCharacter.addEventListener("collide", (e) => {
    const contact = e.contact;
    if(contact.ni.y > 0.5) canJump = true;
});

// ==========================================
// 4. MAIN LOOP
// ==========================================
const clock = new THREE.Clock();

function animate() {
    requestAnimationFrame(animate);
    const delta = Math.min(clock.getDelta(), 0.1); 

    if (isStarted) {
        // Physics step
        world.step(1/60, delta, 3);
        
        camera.position.copy(physicsCharacter.position);
        camera.position.y += 0.5; // Eye level
        
        let speed = 6;
        const forward = new THREE.Vector3();
        const right = new THREE.Vector3();
        const moveVec = new THREE.Vector3(0,0,0);

        if (isDesktop && controls.isLocked) {
            speed = keys.shift ? 15 : 6;
            camera.getWorldDirection(forward);
            forward.y = 0; forward.normalize();
            right.crossVectors(camera.up, forward).normalize();

            if(keys.w) moveVec.add(forward);
            if(keys.s) moveVec.sub(forward);
            if(keys.a) moveVec.add(right);
            if(keys.d) moveVec.sub(right);
        } else if (!isDesktop) {
            // Mobile camera look
            mobileYaw -= touchLookData.x * 2.0 * delta;
            mobilePitch += touchLookData.y * 2.0 * delta;
            mobilePitch = Math.max(-Math.PI/2, Math.min(Math.PI/2, mobilePitch)); // clamp pitch
            camera.rotation.set(mobilePitch, mobileYaw, 0, 'YXZ');

            // Mobile move
            camera.getWorldDirection(forward);
            forward.y = 0; forward.normalize();
            right.crossVectors(camera.up, forward).normalize();
            
            // In nipplejs, vector y is positive up
            moveVec.add(forward.clone().multiplyScalar(touchMoveData.y)); // Forward/Back
            moveVec.add(right.clone().multiplyScalar(touchMoveData.x)); // Left/Right
            
            // Auto Jump on mobile if touching object (basic assist)
            if (touchMoveData.y > 0.5 && canJump && Math.random() > 0.5) {
                // physicsCharacter.velocity.y = 6;
                // canJump = false;
            }
        }

        if(moveVec.lengthSq() > 0) {
            moveVec.normalize().multiplyScalar(speed * 30 * delta); // Force logic
            physicsCharacter.velocity.x += moveVec.x * delta;
            physicsCharacter.velocity.z += moveVec.z * delta;
        }
    }

    renderer.render(scene, camera);
}

// Handle resize
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// Start
fetchAndBuildMap();
animate();
