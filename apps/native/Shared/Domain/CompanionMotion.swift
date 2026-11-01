import Foundation

/// Tot web's shift (19s), breathing (5s), attention (3.2s), glance (13s) and blink (11s).
struct CompanionMotion {
    let shift: Double
    let rotation: Double
    let scaleX: Double
    let scaleY: Double
    let attend: Double
    let glance: Double
    let blink: Double
    let attention: Double

    static func sample(seconds: Double, working: Bool, moving: Bool) -> Self {
        guard moving else { return Self(shift: 0, rotation: 0, scaleX: 1, scaleY: 1, attend: 0, glance: 0, blink: 1, attention: 0) }
        let attention = working ? 1.0 : 0.0
        let breath = wave(seconds, period: 5)
        let shift = keyframes(seconds, period: 19, points: [(0,0), (22,0.009), (41,0.009), (58,0), (74,-0.009), (88,-0.009), (100,0)])
        let glance = keyframes(seconds, period: 13, points: [(0,0),(22,0),(27,-1),(38,-1),(44,0),(66,0),(71,1),(82,1),(88,0),(100,0)])
        let blink = keyframes(seconds, period: 11, points: [(0,1),(19.6,1),(20.3,0.08),(21.5,1),(51.6,1),(52.3,0.08),(53.5,1),(82,1),(82.7,0.08),(83.7,1),(84.5,1),(85.2,0.08),(86.5,1),(100,1)])
        return Self(shift: shift, rotation: shift * 100 + attention * 1.4,
                    scaleX: 1 - 0.004 * (1 + attention) * breath,
                    scaleY: 1 + 0.014 * (1 + attention) * breath,
                    attend: wave(seconds, period: 3.2) * attention,
                    glance: glance * (0.026 - 0.012 * attention), blink: blink, attention: attention)
    }

    private static func wave(_ seconds: Double, period: Double) -> Double {
        (1 - cos(seconds / period * 2 * .pi)) / 2
    }
    private static func keyframes(_ seconds: Double, period: Double, points: [(Double, Double)]) -> Double {
        let at = seconds.truncatingRemainder(dividingBy: period) / period * 100
        for index in 1..<points.count where at <= points[index].0 {
            let previous = points[index - 1], next = points[index]
            let fraction = (at - previous.0) / (next.0 - previous.0)
            let eased = (1 - cos(fraction * .pi)) / 2
            return previous.1 + (next.1 - previous.1) * eased
        }
        return points.last?.1 ?? 0
    }
}
