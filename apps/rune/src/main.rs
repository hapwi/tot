fn main() -> Result<(), String> {
    // Read the paired connection through the launcher's private pipe, never process arguments.
    let connection = serde_json::from_reader(std::io::stdin().lock())
        .map_err(|_| "Could not read the Tot host connection.")?;
    tot_rune::run(connection)
}
