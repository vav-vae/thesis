import unittest

import cv2
import numpy as np

from backend.services.row_alignment import _match_edges, _shift_overlap


class RowAlignmentTests(unittest.TestCase):
    def test_recovers_shift_of_tall_frame(self):
        level = np.full((520, 768), 170, np.uint8)
        level[:, 175:415] = 55
        level[:, 185:405] = 90
        level[257:272, 191:202] = 125
        down = np.roll(level, 27, axis=1)
        level[365:] = 170
        down[:185] = 170
        offset, left, right = _match_edges(level, down)
        self.assertEqual(offset, 27)
        self.assertLess(left, 190)
        self.assertGreater(right, 400)

    def test_short_screen_and_blank_wall_are_not_structural_matches(self):
        image = np.full((520, 768), 180, np.uint8)
        self.assertIsNone(_match_edges(image, image))
        image[225:331, 240:440] = 25
        self.assertIsNone(_match_edges(image, np.roll(image, 27, axis=1)))

    def test_conflicting_displacements_reject_whole_correction(self):
        image = np.full((520, 768), 150, np.uint8)
        image[:, 160:190] = 50
        image[:, 470:500] = 70
        down = np.roll(image, 20, axis=1)
        down[:, 384:] = np.roll(image, -20, axis=1)[:, 384:]
        self.assertIsNone(_match_edges(image, down))

    def test_warp_retains_photo_perimeter_and_does_not_mutate_input(self):
        camera = cv2.detail.CameraParams()
        camera.focal, camera.aspect, camera.ppx, camera.ppy = 240., 1., 160., 120.
        image = np.random.default_rng(8).integers(1, 255, (240, 320, 3), np.uint8)
        original = image.copy()
        result = _shift_overlap(image, camera, np.eye(3, dtype=np.float32), 27)
        np.testing.assert_array_equal(original, image)
        np.testing.assert_array_equal(result[[0, -1]], image[[0, -1]])
        np.testing.assert_array_equal(result[:, [0, -1]], image[:, [0, -1]])
        self.assertFalse(np.array_equal(result, image))
