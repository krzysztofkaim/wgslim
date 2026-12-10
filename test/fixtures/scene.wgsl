// A small ray marched scene: enough of the language for a changed meaning to show in a pixel.
struct Frame {
  resolution: vec2<f32>,
  time: f32,
  steps: u32,
};
struct Hit { distance: f32, material: i32, };

@group(0) @binding(0) var<uniform> frame: Frame;
@id(3) override exposure: f32 = 1.10;

const EPSILON = 0.0010;
const PALETTE = array<vec3<f32>, 3>(vec3(0.90, 0.25, 0.2), vec3(0.2, 0.5, 0.95), vec3(1.0));

fn unusedHelper(distance: f32) -> f32 { return distance * 2.0; }

fn sphere(point: vec3<f32>, radius: f32) -> f32 { return length(point) - radius; }

fn nearer(best: ptr<function, Hit>, distance: f32, material: i32) {
  if (distance < (*best).distance) { *best = Hit(distance, material,); }
}

fn scene(point: vec3<f32>) -> Hit {
  var best = Hit(1000.0, 2);
  for (var i = 0; i < 3; i++) {
    let angle = f32(i) * 2.0 + frame.time;
    let offset = vec3<f32>(cos(angle), 0.0, sin(angle));
    nearer(&best, sphere(point - offset, 0.5), i % 2);
  }
  nearer(&best, point.y + 0.5, 2);
  return best;
}

fn normal(point: vec3<f32>) -> vec3<f32> {
  let e = vec2<f32>(EPSILON, 0.0);
  let here = scene(point).distance;
  return normalize(vec3<f32>(
    scene(point + e.xyy).distance - here,
    scene(point + e.yxy).distance - here,
    scene(point + e.yyx).distance - here,
  ));
}

@vertex
fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn shade(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = (position.xy * 2.0 - frame.resolution) / frame.resolution.y;
  let direction = normalize(vec3<f32>(uv.x, -uv.y - 0.4, 2.0));
  let origin = vec3<f32>(0.0, 1.2, -4.5);
  var travelled = 0.0;
  var color = vec3<f32>(0.04);
  for (var step = 0u; step < frame.steps; step++) {
    let point = origin + direction * travelled;
    let hit = scene(point);
    if (hit.distance < EPSILON) {
      let light = max(dot(normal(point), normalize(vec3<f32>(0.6, 0.8, -0.5))), 0.0);
      var surface = PALETTE[hit.material];
      switch hit.material {
        case 2: {
          let checker = (i32(floor(point.x)) + i32(floor(point.z))) & 1;
          surface *= select(0.4, 1.0, checker == 0);
        }
        default: {}
      }
      { let color_ = surface * (0.15 + light); color = color_; }
      break;
    }
    travelled += hit.distance;
    if (travelled > 20.0) { break; }
  }
  return vec4<f32>(color * exposure, 1.0);
}
