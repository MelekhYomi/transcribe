"""Fetch a speech model during setup, so later use needs no internet."""
import sys

from transcriber import load_model

if __name__ == "__main__":
    load_model(sys.argv[1] if len(sys.argv) > 1 else "standard", announce=print)
    print("Speech model is ready.")
