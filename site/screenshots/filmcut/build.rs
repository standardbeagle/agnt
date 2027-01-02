// libvpx, libturbojpeg and libopus come from the system (Debian and Ubuntu: libvpx-dev,
// libturbojpeg0-dev, libopus-dev). FILMCUT_LIBS names a folder with include/ and lib/ to link their
// static archives from instead.
fn main() {
    println!("cargo:rerun-if-changed=src/shim.c");
    println!("cargo:rerun-if-env-changed=FILMCUT_LIBS");
    let mut shim = cc::Build::new();
    shim.file("src/shim.c").opt_level(3);
    let kind = match std::env::var("FILMCUT_LIBS") {
        Ok(dir) => {
            shim.include(format!("{dir}/include"));
            println!("cargo:rustc-link-search=native={dir}/lib");
            "static"
        }
        Err(_) => "dylib",
    };
    shim.compile("shim");
    println!("cargo:rustc-link-lib={kind}=vpx");
    println!("cargo:rustc-link-lib={kind}=turbojpeg");
    println!("cargo:rustc-link-lib={kind}=opus");
    println!("cargo:rustc-link-lib=m");
}
