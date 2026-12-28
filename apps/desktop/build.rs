fn main() {
    #[cfg(feature = "desktop")]
    {
        // Generate a small, synthetic board glyph for Tauri at build time.
        std::fs::create_dir_all("target").unwrap();
        let mut icon = png::Encoder::new(std::fs::File::create("target/icon.png").unwrap(), 32, 32);
        icon.set_color(png::ColorType::Rgba);
        let mut buffer = Vec::new();
        for y in 0..32 {
            for x in 0..32 {
                let copper = (x == y || x == y + 1 || x + 1 == y)
                    || ([7i32, 24]
                        .iter()
                        .any(|n| (x - n).pow(2) + (y - n).pow(2) <= 16));
                buffer.extend(if copper {
                    [255, 204, 106, 255]
                } else {
                    [16, 57, 54, 255]
                });
            }
        }
        icon.write_header()
            .unwrap()
            .write_image_data(&buffer)
            .unwrap();
        tauri_build::build();
    }
}
