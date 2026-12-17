//! Self-contained ISO/IEC 18004 QR Code encoder (Byte mode, EC Level L, Versions 1–20)
//! rendering directly to `rune::Pixels` for native pairing display without external crates.

use rune::Pixels;

/// Encoded square QR matrix (without quiet zone).
#[derive(Clone, Debug)]
pub(crate) struct QrMatrix {
    pub size: usize,
    /// Row-major `size * size` modules (`true` = dark, `false` = light).
    pub modules: Vec<bool>,
}

impl QrMatrix {
    pub fn get(&self, x: usize, y: usize) -> bool {
        self.modules[y * self.size + x]
    }

    /// Render the QR matrix to an RGBA `rune::Pixels` buffer with a 4-module white quiet zone.
    pub fn to_pixels(&self, scale: usize) -> Pixels {
        let scale = scale.max(1);
        let quiet = 4usize;
        let total_mods = self.size + quiet * 2;
        let dim = total_mods * scale;
        let mut rgba = vec![255u8; dim * dim * 4];
        for my in 0..self.size {
            for mx in 0..self.size {
                if !self.get(mx, my) {
                    continue;
                }
                let px0 = (mx + quiet) * scale;
                let py0 = (my + quiet) * scale;
                for dy in 0..scale {
                    let row_off = (py0 + dy) * dim;
                    for dx in 0..scale {
                        let idx = (row_off + px0 + dx) * 4;
                        rgba[idx] = 17;
                        rgba[idx + 1] = 17;
                        rgba[idx + 2] = 17;
                        rgba[idx + 3] = 255;
                    }
                }
            }
        }
        Pixels::from_rgba(dim as u32, dim as u32, rgba)
    }
}

/// Version parameters for EC Level L (Versions 1..=20), per ISO/IEC 18004 Table 9.
/// `(total_data_cw, ec_cw_per_block, group1_blocks, group1_data_cw, group2_blocks, group2_data_cw)`
const VERSION_L_SPECS: &[(usize, usize, usize, usize, usize, usize)] = &[
    (19, 7, 1, 19, 0, 0),       // V1
    (34, 10, 1, 34, 0, 0),      // V2
    (55, 15, 1, 55, 0, 0),      // V3
    (80, 20, 1, 80, 0, 0),      // V4
    (108, 26, 1, 108, 0, 0),    // V5
    (136, 18, 2, 68, 0, 0),     // V6
    (156, 20, 2, 78, 0, 0),     // V7
    (194, 24, 2, 97, 0, 0),     // V8
    (232, 30, 2, 116, 0, 0),    // V9
    (274, 18, 2, 68, 2, 69),    // V10
    (324, 20, 4, 81, 0, 0),     // V11
    (370, 24, 2, 92, 2, 93),    // V12
    (428, 26, 4, 107, 0, 0),    // V13
    (461, 30, 3, 115, 1, 116),  // V14
    (523, 22, 5, 87, 1, 88),    // V15
    (589, 24, 5, 98, 1, 99),    // V16
    (647, 28, 1, 107, 5, 108),  // V17
    (721, 30, 5, 120, 1, 121),  // V18
    (795, 28, 3, 113, 4, 114),  // V19
    (861, 28, 3, 107, 5, 108),  // V20
];

/// Alignment pattern center coordinates for versions 2..=20 (ISO/IEC 18004 Table E.1).
fn alignment_centers(version: usize) -> &'static [usize] {
    match version {
        1 => &[],
        2 => &[6, 18],
        3 => &[6, 22],
        4 => &[6, 26],
        5 => &[6, 30],
        6 => &[6, 34],
        7 => &[6, 22, 38],
        8 => &[6, 24, 42],
        9 => &[6, 26, 46],
        10 => &[6, 28, 50],
        11 => &[6, 30, 54],
        12 => &[6, 32, 58],
        13 => &[6, 34, 62],
        14 => &[6, 26, 46, 66],
        15 => &[6, 26, 48, 70],
        16 => &[6, 26, 50, 74],
        17 => &[6, 30, 54, 78],
        18 => &[6, 30, 56, 82],
        19 => &[6, 30, 58, 86],
        20 => &[6, 34, 62, 90],
        _ => &[],
    }
}

/// Encode UTF-8 text as a QR Code matrix (Byte mode, EC Level L).
pub(crate) fn encode_qr(text: &str) -> Result<QrMatrix, String> {
    let bytes = text.as_bytes();
    let version = select_version(bytes.len())
        .ok_or_else(|| "Pairing link is too long for QR encoding.".to_owned())?;
    let spec = VERSION_L_SPECS[version - 1];
    let data_cw = encode_data_codewords(bytes, version, spec.0);
    let interleaved = interleave_blocks(&data_cw, spec);

    let size = version * 4 + 17;
    let mut base = vec![false; size * size];
    let mut is_func = vec![false; size * size];

    place_function_patterns(version, size, &mut base, &mut is_func);
    place_data_bits(&interleaved, size, &is_func, &mut base);

    let mut best_mask = 0u8;
    let mut best_score = u32::MAX;
    let mut best_modules = base.clone();

    for mask in 0..8u8 {
        let mut candidate = base.clone();
        apply_mask(mask, size, &is_func, &mut candidate);
        place_format_bits(mask, size, &mut candidate);
        let score = penalty_score(&candidate, size);
        if score < best_score {
            best_score = score;
            best_mask = mask;
            best_modules = candidate;
        }
    }
    let _ = best_mask;

    Ok(QrMatrix {
        size,
        modules: best_modules,
    })
}

fn select_version(byte_len: usize) -> Option<usize> {
    for (idx, &(total_data_cw, ..)) in VERSION_L_SPECS.iter().enumerate() {
        let version = idx + 1;
        let cc_bits = if version <= 9 { 8 } else { 16 };
        let needed_bits = 4 + cc_bits + byte_len * 8;
        if needed_bits <= total_data_cw * 8 {
            return Some(version);
        }
    }
    None
}

fn encode_data_codewords(bytes: &[u8], version: usize, total_data_cw: usize) -> Vec<u8> {
    let mut bits: Vec<bool> = Vec::with_capacity(total_data_cw * 8);
    let push_bits = |bits: &mut Vec<bool>, val: u32, len: usize| {
        for i in (0..len).rev() {
            bits.push(((val >> i) & 1) != 0);
        }
    };

    // Byte mode indicator = 0100
    push_bits(&mut bits, 0b0100, 4);
    let cc_bits = if version <= 9 { 8 } else { 16 };
    push_bits(&mut bits, bytes.len() as u32, cc_bits);
    for &b in bytes {
        push_bits(&mut bits, b as u32, 8);
    }

    let capacity_bits = total_data_cw * 8;
    let term = (capacity_bits - bits.len()).min(4);
    push_bits(&mut bits, 0, term);
    while !bits.len().is_multiple_of(8) {
        bits.push(false);
    }

    let mut cw = Vec::with_capacity(total_data_cw);
    for chunk in bits.as_chunks::<8>().0 {
        let mut byte = 0u8;
        for &bit in chunk {
            byte = (byte << 1) | u8::from(bit);
        }
        cw.push(byte);
    }

    let pad = [0xECu8, 0x11u8];
    let mut pad_i = 0;
    while cw.len() < total_data_cw {
        cw.push(pad[pad_i % 2]);
        pad_i += 1;
    }
    cw
}

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            p ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1D;
        }
        b >>= 1;
    }
    p
}

fn rs_generator(degree: usize) -> Vec<u8> {
    let mut poly = vec![0u8; degree];
    poly[degree - 1] = 1;
    let mut root = 1u8;
    for _ in 0..degree {
        for j in 0..degree {
            poly[j] = gf_mul(poly[j], root);
            if j + 1 < degree {
                poly[j] ^= poly[j + 1];
            }
        }
        root = gf_mul(root, 2);
    }
    poly
}

fn rs_remainder(data: &[u8], ec_len: usize) -> Vec<u8> {
    let generator = rs_generator(ec_len);
    let mut rem = vec![0u8; ec_len];
    for &b in data {
        let factor = b ^ rem[0];
        rem.rotate_left(1);
        rem[ec_len - 1] = 0;
        for (r, &g) in rem.iter_mut().zip(generator.iter()) {
            *r ^= gf_mul(g, factor);
        }
    }
    rem
}

fn interleave_blocks(
    data_cw: &[u8],
    spec: (usize, usize, usize, usize, usize, usize),
) -> Vec<u8> {
    let (_, ec_len, g1_blocks, g1_cw, g2_blocks, g2_cw) = spec;
    let mut data_blocks: Vec<&[u8]> = Vec::with_capacity(g1_blocks + g2_blocks);
    let mut ec_blocks: Vec<Vec<u8>> = Vec::with_capacity(g1_blocks + g2_blocks);

    let mut offset = 0;
    for _ in 0..g1_blocks {
        let block = &data_cw[offset..offset + g1_cw];
        offset += g1_cw;
        ec_blocks.push(rs_remainder(block, ec_len));
        data_blocks.push(block);
    }
    for _ in 0..g2_blocks {
        let block = &data_cw[offset..offset + g2_cw];
        offset += g2_cw;
        ec_blocks.push(rs_remainder(block, ec_len));
        data_blocks.push(block);
    }

    let max_data = g1_cw.max(g2_cw);
    let mut out = Vec::with_capacity(data_cw.len() + (g1_blocks + g2_blocks) * ec_len);
    for i in 0..max_data {
        for block in &data_blocks {
            if i < block.len() {
                out.push(block[i]);
            }
        }
    }
    for i in 0..ec_len {
        for block in &ec_blocks {
            out.push(block[i]);
        }
    }
    out
}

fn set_func(modules: &mut [bool], is_func: &mut [bool], size: usize, x: usize, y: usize, dark: bool) {
    let idx = y * size + x;
    modules[idx] = dark;
    is_func[idx] = true;
}

fn place_finder(modules: &mut [bool], is_func: &mut [bool], size: usize, ox: isize, oy: isize) {
    for dy in -1..=7isize {
        for dx in -1..=7isize {
            let x = ox + dx;
            let y = oy + dy;
            if x < 0 || y < 0 || x >= size as isize || y >= size as isize {
                continue;
            }
            let dark = (0..=6).contains(&dx)
                && (0..=6).contains(&dy)
                && (dx == 0 || dx == 6 || dy == 0 || dy == 6 || ((2..=4).contains(&dx) && (2..=4).contains(&dy)));
            set_func(modules, is_func, size, x as usize, y as usize, dark);
        }
    }
}

fn place_alignment(modules: &mut [bool], is_func: &mut [bool], size: usize, cx: usize, cy: usize) {
    for dy in -2..=2isize {
        for dx in -2..=2isize {
            let x = (cx as isize + dx) as usize;
            let y = (cy as isize + dy) as usize;
            let dist = dx.abs().max(dy.abs());
            set_func(modules, is_func, size, x, y, dist != 1);
        }
    }
}

fn place_function_patterns(version: usize, size: usize, modules: &mut [bool], is_func: &mut [bool]) {
    // Timing patterns
    for i in 0..size {
        set_func(modules, is_func, size, i, 6, i % 2 == 0);
        set_func(modules, is_func, size, 6, i, i % 2 == 0);
    }

    // Three finder patterns + separators
    place_finder(modules, is_func, size, 0, 0);
    place_finder(modules, is_func, size, (size - 7) as isize, 0);
    place_finder(modules, is_func, size, 0, (size - 7) as isize);

    // Alignment patterns
    let centers = alignment_centers(version);
    for (iy, &cy) in centers.iter().enumerate() {
        for (ix, &cx) in centers.iter().enumerate() {
            let last = centers.len() - 1;
            if (ix == 0 && iy == 0) || (ix == 0 && iy == last) || (ix == last && iy == 0) {
                continue;
            }
            place_alignment(modules, is_func, size, cx, cy);
        }
    }

    // Reserve format information areas + dark module
    for i in 0..=8 {
        if i != 6 {
            set_func(modules, is_func, size, 8, i, false);
            set_func(modules, is_func, size, i, 8, false);
        }
    }
    for i in 0..8 {
        set_func(modules, is_func, size, size - 1 - i, 8, false);
        set_func(modules, is_func, size, 8, size - 1 - i, false);
    }
    set_func(modules, is_func, size, 8, size - 8, true);

    // Version information (versions >= 7)
    if version >= 7 {
        let mut rem = version as u32;
        for _ in 0..12 {
            rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
        }
        let bits = ((version as u32) << 12) | rem;
        for i in 0..18 {
            let dark = ((bits >> i) & 1) != 0;
            let a = size - 11 + (i % 3);
            let b = i / 3;
            set_func(modules, is_func, size, a, b, dark);
            set_func(modules, is_func, size, b, a, dark);
        }
    }
}

fn place_data_bits(codewords: &[u8], size: usize, is_func: &[bool], modules: &mut [bool]) {
    let mut bit_idx = 0usize;
    let total_bits = codewords.len() * 8;
    let mut upward = true;
    let mut right = (size - 1) as isize;

    while right >= 1 {
        if right == 6 {
            right -= 1;
        }
        for step in 0..size {
            let y = if upward { size - 1 - step } else { step };
            for col_off in 0..2isize {
                let x = (right - col_off) as usize;
                let idx = y * size + x;
                if !is_func[idx] {
                    let dark = if bit_idx < total_bits {
                        ((codewords[bit_idx / 8] >> (7 - (bit_idx % 8))) & 1) != 0
                    } else {
                        false
                    };
                    modules[idx] = dark;
                    bit_idx += 1;
                }
            }
        }
        upward = !upward;
        right -= 2;
    }
}

fn apply_mask(mask: u8, size: usize, is_func: &[bool], modules: &mut [bool]) {
    for y in 0..size {
        for x in 0..size {
            let idx = y * size + x;
            if is_func[idx] {
                continue;
            }
            let invert = match mask {
                0 => (x + y) % 2 == 0,
                1 => y % 2 == 0,
                2 => x % 3 == 0,
                3 => (x + y) % 3 == 0,
                4 => (y / 2 + x / 3) % 2 == 0,
                5 => (x * y) % 2 + (x * y) % 3 == 0,
                6 => ((x * y) % 2 + (x * y) % 3) % 2 == 0,
                7 => ((x + y) % 2 + (x * y) % 3) % 2 == 0,
                _ => false,
            };
            if invert {
                modules[idx] = !modules[idx];
            }
        }
    }
}

fn place_format_bits(mask: u8, size: usize, modules: &mut [bool]) {
    // EC Level L format indicator = 01
    let data = (0b01u32 << 3) | (mask as u32);
    let mut rem = data;
    for _ in 0..10 {
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    let bits = ((data << 10) | rem) ^ 0x5412;

    // First copy (around top-left finder)
    for i in 0..=5 {
        modules[i * size + 8] = ((bits >> i) & 1) != 0;
    }
    modules[7 * size + 8] = ((bits >> 6) & 1) != 0;
    modules[8 * size + 8] = ((bits >> 7) & 1) != 0;
    modules[8 * size + 7] = ((bits >> 8) & 1) != 0;
    for i in 9..15 {
        modules[8 * size + (14 - i)] = ((bits >> i) & 1) != 0;
    }

    // Second copy (top-right and bottom-left)
    for i in 0..8 {
        modules[8 * size + (size - 1 - i)] = ((bits >> i) & 1) != 0;
    }
    for i in 8..15 {
        modules[(size - 15 + i) * size + 8] = ((bits >> i) & 1) != 0;
    }
}

fn penalty_score(modules: &[bool], size: usize) -> u32 {
    let mut score = 0u32;

    // Rule 1: 5+ consecutive same-color modules in rows & columns
    for y in 0..size {
        let mut run_color = false;
        let mut run_len = 0u32;
        for x in 0..size {
            let color = modules[y * size + x];
            if x == 0 || color != run_color {
                run_color = color;
                run_len = 1;
            } else {
                run_len += 1;
                if run_len == 5 {
                    score += 3;
                } else if run_len > 5 {
                    score += 1;
                }
            }
        }
    }
    for x in 0..size {
        let mut run_color = false;
        let mut run_len = 0u32;
        for y in 0..size {
            let color = modules[y * size + x];
            if y == 0 || color != run_color {
                run_color = color;
                run_len = 1;
            } else {
                run_len += 1;
                if run_len == 5 {
                    score += 3;
                } else if run_len > 5 {
                    score += 1;
                }
            }
        }
    }

    // Rule 2: 2x2 blocks of same color
    for y in 0..size - 1 {
        for x in 0..size - 1 {
            let c = modules[y * size + x];
            if c == modules[y * size + x + 1]
                && c == modules[(y + 1) * size + x]
                && c == modules[(y + 1) * size + x + 1]
            {
                score += 3;
            }
        }
    }

    // Rule 4: balance of dark vs light modules
    let dark = modules.iter().filter(|&&m| m).count() as i32;
    let total = (size * size) as i32;
    let k = ((dark * 20 - total * 10).abs() + total - 1) / total - 1;
    if k > 0 {
        score += (k as u32) * 10;
    }

    score
}
