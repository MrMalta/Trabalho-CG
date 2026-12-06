import * as THREE from 'three';

const VERT = /* glsl */ `
  uniform float uTime;
  varying vec3 vPosMundo;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 p = position;
    p.z += sin(p.x * 0.8 + uTime) * 0.04 + sin(p.y * 1.1 + uTime * 1.3) * 0.03;  // ondas leves
    vec4 w = modelMatrix * vec4(p, 1.0);
    vPosMundo = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCorRasa, uCorFunda, uSolDir, uSolCor;
  varying vec3 vPosMundo;

  void main() {
    // normal falsa a partir de ondas (barato, sem textura)
    vec2 q = vPosMundo.xz;
    vec3 n = normalize(vec3(
      sin(q.x * 1.7 + uTime) * 0.08 + sin(q.y * 3.1 - uTime * 1.2) * 0.05,
      1.0,
      sin(q.y * 1.9 + uTime * 0.9) * 0.08 + sin(q.x * 2.7 + uTime * 1.4) * 0.05));

    vec3 v = normalize(cameraPosition - vPosMundo);
    float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.0);    // mais reflexo em ângulo raso

    vec3 base = mix(uCorFunda, uCorRasa, fresnel);
    vec3 r = reflect(-uSolDir, n);
    float brilho = pow(max(dot(r, v), 0.0), 120.0);         // reflexo do sol

    gl_FragColor = vec4(base + uSolCor * brilho, 0.85);
    #include <colorspace_fragment>
  }
`;

export class Agua {
  constructor(scene, { largura = 50, comprimento = 50, y = 0 } = {}) {
    this.uniforms = {
      uTime: { value: 0 },
      uCorRasa: { value: new THREE.Color(0.35, 0.6, 0.7) },
      uCorFunda: { value: new THREE.Color(0.02, 0.15, 0.25) },
      uSolDir: { value: new THREE.Vector3(0, 1, 0) },
      uSolCor: { value: new THREE.Color(1, 1, 1) },
    };
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(largura, comprimento, 64, 64),
      new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT,
        fragmentShader: FRAG, transparent: true, side: THREE.DoubleSide }));
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = y;
    this.mesh.userData.noCast = true;
    scene.add(this.mesh);
  }
  update(delta, sky) {
    this.uniforms.uTime.value += delta;
    this.uniforms.uSolDir.value.copy(sky.uniforms.uSolDir.value);   // reaproveita o seguirLuz
    this.uniforms.uSolCor.value.copy(sky.uniforms.uSolCor.value);
  }
}