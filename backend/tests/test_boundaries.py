import unittest

import numpy as np

from backend.services.boundaries import align_upper_frames, soften_flat_seams, straighten_trim


class BoundaryTests(unittest.TestCase):
    def test_wall_spike_removed_across_processing_strips(self):
        image = np.full((410, 160, 3), 120, np.uint8)
        image[:, 80] = 150
        image[:, 30] = 150
        labels = np.zeros((410, 160), np.int16)
        labels[:, 80:] = 1
        soften_flat_seams(image, labels)
        self.assertTrue(np.all(image[:, 80] == 120))
        self.assertTrue(np.all(image[:, 30] == 150))

    def test_real_edges_and_missing_coverage_are_protected(self):
        image = np.full((220, 100, 3), 90, np.uint8)
        image[:, 50:] = 200
        image[:, 10] = 125
        labels = np.zeros(image.shape[:2], np.int16)
        labels[:, :10] = -1
        labels[:, 50:] = 1
        original = image.copy()
        soften_flat_seams(image, labels)
        np.testing.assert_array_equal(original, image)

    def test_frame_registration_requires_shared_support(self):
        level = np.full((888, 4096, 3), 190, np.uint8)
        level[730:, 1300:1570] = 60
        ring = np.roll(level, -24, axis=1)
        original = ring.copy()
        shared = np.zeros(level.shape[:2], bool)
        align_upper_frames(level, ring, shared)
        np.testing.assert_array_equal(original, ring)
        shared[:] = True
        align_upper_frames(level, ring, shared)
        np.testing.assert_array_equal(level[810], ring[810])
        np.testing.assert_array_equal(original[:630], ring[:630])

    def test_trim_step_inside_one_source_is_untouched(self):
        image = np.full((1024, 2048, 3), 150, np.uint8)
        image[270:280, :1024] = 15
        image[274:284, 1024:] = 15
        original = image.copy()
        straighten_trim(image, np.zeros(image.shape[:2], np.int16), [], [], [], [])
        np.testing.assert_array_equal(image, original)
