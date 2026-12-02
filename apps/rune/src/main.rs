fn main() -> Result<(), String> {
    tot_rune::run_from_reader(std::io::stdin().lock())
}
