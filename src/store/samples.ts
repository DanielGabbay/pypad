export const SAMPLE_FILES: Record<string, string> = {
  "main.py": `"""Welcome to PyPad.

Tap the gutter next to a line number to set a breakpoint, then press Debug.
Run executes the file at full speed.
"""
from shapes import Circle, Rectangle


def fibonacci(n):
    a, b = 0, 1
    sequence = []
    for _ in range(n):
        sequence.append(a)
        a, b = b, a + b
    return sequence


def describe(shapes):
    report = {}
    for shape in shapes:
        report[shape.name] = round(shape.area(), 2)
    return report


def main():
    numbers = fibonacci(10)
    print("Fibonacci:", numbers)

    shapes = [Circle(1.5), Rectangle(2, 3), Circle(0.5)]
    report = describe(shapes)
    for name, area in report.items():
        print(f"{name:<12} area = {area}")

    name = input("What is your name? ")
    print(f"Hello, {name}!")


if __name__ == "__main__":
    main()
`,
  "shapes.py": `import math


class Shape:
    name = "shape"

    def area(self):
        raise NotImplementedError


class Circle(Shape):
    def __init__(self, radius):
        self.radius = radius
        self.name = f"circle r={radius}"

    def area(self):
        return math.pi * self.radius ** 2


class Rectangle(Shape):
    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.name = f"rect {width}x{height}"

    def area(self):
        return self.width * self.height
`,
  "plot_demo.py": `"""Plots appear in the Plots tab. numpy and matplotlib download on first use."""
import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 4 * np.pi, 400)

fig, ax = plt.subplots(figsize=(7, 4))
for k in (1, 2, 3):
    ax.plot(x, np.sin(k * x) / k, label=f"sin({k}x)/{k}")
ax.set_title("Harmonics")
ax.legend()
ax.grid(alpha=0.3)
plt.show()
`,
};
