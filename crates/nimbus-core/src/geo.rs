//! Great-circle helpers (nautical miles, degrees).

const EARTH_RADIUS_NM: f64 = 3440.065;

pub fn distance_nm(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_NM * a.sqrt().min(1.0).asin()
}

/// Initial true bearing from point 1 to point 2, 0-360.
pub fn bearing_deg(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let d_lon = (lon2 - lon1).to_radians();
    let y = d_lon.sin() * p2.cos();
    let x = p1.cos() * p2.sin() - p1.sin() * p2.cos() * d_lon.cos();
    (y.atan2(x).to_degrees() + 360.0) % 360.0
}

/// Point reached from a start point on a true bearing after `dist_nm`.
pub fn destination(lat: f64, lon: f64, bearing: f64, dist_nm: f64) -> (f64, f64) {
    let d = dist_nm / EARTH_RADIUS_NM;
    let (p1, l1, b) = (lat.to_radians(), lon.to_radians(), bearing.to_radians());
    let p2 = (p1.sin() * d.cos() + p1.cos() * d.sin() * b.cos()).asin();
    let l2 = l1 + (b.sin() * d.sin() * p1.cos()).atan2(d.cos() - p1.sin() * p2.sin());
    (p2.to_degrees(), ((l2.to_degrees() + 540.0) % 360.0) - 180.0)
}

/// Smallest signed difference from heading `from` to `to`, -180..180.
pub fn heading_diff(from: f64, to: f64) -> f64 {
    ((to - from + 540.0) % 360.0) - 180.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eham_to_egll() {
        let d = distance_nm(52.3086, 4.7639, 51.4775, -0.4614);
        assert!((d - 200.0).abs() < 3.0, "{d}");
        let b = bearing_deg(52.3086, 4.7639, 51.4775, -0.4614);
        assert!((b - 255.0).abs() < 3.0, "{b}");
    }

    #[test]
    fn destination_round_trip() {
        let (lat, lon) = destination(52.0, 4.0, 90.0, 60.0);
        assert!((distance_nm(52.0, 4.0, lat, lon) - 60.0).abs() < 0.01);
    }

    #[test]
    fn heading_wraps() {
        assert_eq!(heading_diff(350.0, 10.0), 20.0);
        assert_eq!(heading_diff(10.0, 350.0), -20.0);
    }
}
