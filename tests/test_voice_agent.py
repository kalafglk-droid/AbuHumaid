import unittest

from tools.voice_agent import find_wake_tail, normalize_arabic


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


if __name__ == "__main__":
    unittest.main()
