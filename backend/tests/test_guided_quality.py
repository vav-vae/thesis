import unittest

import cv2
import numpy as np

from backend.services.nadir import repair_nadir
from backend.services.spherical import _balance_overlaps


def floor_scene(grid=True, garment=True, shadow=True):
    tile = np.full((600, 600, 3), 176, np.uint8)
    if grid:
        for pos in range(40, 600, 130):
            tile[pos] = tile[:, pos] = 146
    if shadow:
        cv2.ellipse(tile, (312, 192), (51, 100), 0, 0, 360, (88, 85, 80), -1)
    if garment:
        cv2.ellipse(tile, (300, 280), (80, 40), 6, 0, 360, (45, 30, 115), -1)
        for x in [285, 315]:
            cv2.ellipse(tile, (x, 324), (11, 30), 0, 0, 360, (35, 40, 50), -1)
    pano = np.full((1024, 2048, 3), 130, np.uint8)
    yaw = (np.arange(2048, dtype=np.float32) + .5) * np.pi / 1024 - np.pi
    r = 300 * np.tan((np.arange(256, 0, -1, dtype=np.float32)[:, None] - .5) * np.pi / 1024)
    pano[-256:] = cv2.remap(tile, 300 + r * np.sin(yaw), 300 - r * np.cos(yaw), cv2.INTER_LINEAR)
    return pano


class GuidedQualityTests(unittest.TestCase):
    def test_repair_is_local_and_disclosed(self):
        image = floor_scene()
        initial = image.copy()
        mask = np.zeros(image.shape[:2], np.uint8)
        self.assertTrue(repair_nadir(image, 255 - mask, mask))
        self.assertTrue(np.all(mask[-1] == 255))
        self.assertFalse(mask[:-256].any())
        self.assertGreater(image[-1].mean(), 135)
        self.assertFalse(np.any((mask == 0) & np.any(initial != image, axis=2)))

    def test_skip_ambiguous_scenes_or_missing_evidence(self):
        for options in [dict(grid=False), dict(garment=False), dict(shadow=False), {}]:
            with self.subTest(options=options):
                image = floor_scene(**options)
                initial = image.copy()
                mask = np.zeros(image.shape[:2], np.uint8)
                evidence = 255 - mask
                if not options:
                    evidence[-1] = 0
                self.assertFalse(repair_nadir(image, evidence, mask))
                self.assertFalse(mask.any())
                np.testing.assert_array_equal(image, initial)

    def test_directly_below_never_samples_ceiling(self):
        image = floor_scene()
        image[0] = 255
        mask = np.zeros(image.shape[:2], np.uint8)
        self.assertTrue(repair_nadir(image, 255 - mask, mask))
        self.assertTrue(np.all(image[0] == 255))

    def test_already_disclosed_small_gap_does_not_block_floor(self):
        image = floor_scene()
        filled = np.zeros(image.shape[:2], np.uint8)
        filled[-8:-6, :12] = 255
        mask = np.zeros_like(filled)
        self.assertTrue(repair_nadir(image, 255 - filled, mask, filled=filled))
        self.assertTrue(np.all(mask[filled > 0] == 255))

    def test_excluded_downward_photo_can_confirm_bounded_gap_only(self):
        photo = np.full((120, 160, 3), 170, np.uint8)
        for depth, obstruction, expected in [(95, False, False), (95, True, True), (155, True, False)]:
            with self.subTest(depth=depth, obstruction=obstruction):
                image = floor_scene()
                mask = np.zeros(image.shape[:2], np.uint8)
                evidence = 255 - mask
                evidence[-depth:] = 0
                image[-depth:] = 0
                if obstruction:
                    photo[82:, 30:130] = (30, 10, 110)
                applied = repair_nadir(image, evidence, mask, downward=photo)
                self.assertEqual(applied, expected)
                if applied:
                    self.assertTrue(np.all(mask[-depth:] == 255))
                    self.assertGreater(image[-1].mean(), 130)
                else:
                    self.assertFalse(mask.any())

    def test_balance_midtones_but_ignore_clipping_and_disjoint_views(self):
        images = [np.full((128, 128, 3), v, np.uint8) for v in [150, 170, 255, 155]]
        masks = [np.full((128, 128), 255, np.uint8) for _ in images]
        masks[-1][:] = 0
        gains = _balance_overlaps(images, masks, np.ones((4, 3), np.float32))
        self.assertLess(abs(150 * gains[0, 0] - 170 * gains[1, 0]), 5)
        np.testing.assert_array_equal(gains[2:], 1)
        np.testing.assert_array_equal(gains[:, 0], gains[:, 2])
