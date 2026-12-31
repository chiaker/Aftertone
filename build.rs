fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-changed=ui/aftertone.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        winresource::WindowsResource::new()
            .set_icon("ui/aftertone.ico")
            .set("FileDescription", "Aftertone")
            .set("ProductName", "Aftertone")
            .compile()?;
    }
    Ok(())
}
