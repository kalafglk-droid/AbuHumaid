import unittest

import base64
import io
import wave

from tools.voice_agent import encode_wav_base64, find_wake_tail, normalize_arabic


class WakePhraseTests(unittest.TestCase):
    def test_simple_wake_phrase(self):
        self.assertEqual(find_wake_tail("أبو حميد افتح كروم"), "افتح كروم")

    def test_wake_phrase_with_invocation(self):
        self.assertEqual(find_wake_tail("يا أبو حميد شغل ستيم"), "شغل ستيم")

    def test_wake_phrase_without_command(self):
        self.assertEqual(find_wake_tail("أبو حميد"), "")

    def test_arabic_diacritics_are_ignored(self):
        self.assertEqual(find_wake_tail("يا أبو حُميد افتح يوتيوب"), "افتح يوتيوب")

    def test_ordinary_sentence_is_not_a_wake_phrase(self):
        self.assertIsNone(find_wake_tail("افتح كروم"))

    def test_arabic_letter_variants_are_normalized(self):
        self.assertEqual(normalize_arabic("أَبُو حَمِيد"), "ابو حميد")

    def test_voice_audio_is_wrapped_as_mono_16khz_wav(self):
        pcm = b"\x00\x00" * 1600
        encoded = encode_wav_base64([pcm[:1600], pcm[1600:]])
        wav_bytes = base64.b64decode(encoded)
        with wave.open(io.BytesIO(wav_bytes), "rb") as wav_file:
            self.assertEqual(wav_file.getnchannels(), 1)
            self.assertEqual(wav_file.getsampwidth(), 2)
            self.assertEqual(wav_file.getframerate(), 16000)
            self.assertEqual(wav_file.getnframes(), 1600)


if __name__ == "__main__":
    unittest.main()
