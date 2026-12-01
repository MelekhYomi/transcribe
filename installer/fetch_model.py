"""Download the standard speech model as plain files, to include in the installer."""
import sys

from faster_whisper.utils import download_model

download_model("large-v3-turbo", output_dir=sys.argv[1])
